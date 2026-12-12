#!/usr/bin/env node
// _limits.mjs - recognize a Claude usage/rate limit and work out when it resets.
// Zero dependencies. Library (imported by chunk-exec tests, _dispatch.mjs, _hook.mjs) and CLI.
//
// Approach ported from sleepytoken (erkamyaman/sleepytoken, src/limits.rs), with its one
// known bug designed out: the reference time for "resets 5pm" is ALWAYS the time the
// message was produced (the event timestamp), never the wall clock when we happen to read
// it. Reading a stale message against "now" blocked an agent for up to seven days there.
//
// Signals, best first:
//   1. StopFailure hook with matcher rate_limit (official; handled in _hook.mjs).
//   2. Headless stream-json: system/api_retry with error "rate_limit", the undocumented
//      rate_limit_event {status:"rejected", resetsAt, rateLimitType}, or an assistant
//      message with error "rate_limit" (detectFromStreamEvent).
//   3. Free text such as "You've hit your limit · resets 7pm (Europe/Lisbon)" (detectLimit).
//
// CLI:
//   node _limits.mjs check  --text "<text>" [--at <iso>]            -> JSON verdict
//   node _limits.mjs record [<run-id>] --resets-at <iso|""> [--type <t>] [--source <s>]
//   node _limits.mjs status [<run-id>]                               -> JSON record or {}
//   node _limits.mjs clear  [<run-id>]
// Without a run id, record/status/clear act on the store-wide record (_rate_limit.json),
// which is what the dispatcher honours: every run on this machine shares one account.

import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { childDir, isDir, readJsonOr, storeRoot, writeJsonAtomic } from "./_store.mjs";

// Deliberately specific: a task ABOUT rate limiting ("add rate limiting to the checkout
// route") must not read as the agent being rate limited. Bare "rate limit" is not here.
export const LIMIT_PATTERNS = [
  /claude ai usage limit/i,
  /usage limit (?:reached|exceeded|hit)/i,
  /you(?:'|’)?ve (?:hit|reached) (?:your |the )?(?:[\w-]+ ){0,3}limit/i,
  /hit (?:your|the) (?:[\w-]+ ){0,3}limit/i,
  /\b(?:session|weekly|daily|monthly|5-hour|five[ _-]hour|opus|sonnet) (?:usage |rate )?limit (?:reached|exceeded|hit)/i,
  /\breached your (?:weekly|daily|monthly|session) (?:usage |rate )?limit/i,
  /\brate limit (?:reached|exceeded) for this model/i,
  /\bhit the rate limit for this model/i,
  /\brate limited\. pausing/i,
  /\byou(?:'|’)?ve been rate[ -]limited/i,
  /\b\d-hour limit\b/i,
  /\bout of (?:extra )?(?:credits|tokens|usage)\b/i,
  /\bquota (?:exceeded|exhausted)\b/i,
  /\bresource_exhausted\b/i,
  /\btoo many requests\b/i,
  /\bapi error:? 429\b/i,
  /\bstatus(?:_code)?["']?\s*[:=]\s*429\b/i,
  /"error"\s*:\s*"rate_limit"/i,
];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const UNIT_MS = { d: 86400000, h: 3600000, m: 60000, s: 1000 };

export function matchLimit(text) {
  if (typeof text !== "string" || !text) return null;
  for (const re of LIMIT_PATTERNS) {
    const m = text.match(re);
    if (m) return m[0];
  }
  return null;
}

// --- time zone helpers (Intl only) -------------------------------------------------

function zoneParts(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = {};
  for (const { type, value } of fmt.formatToParts(new Date(ms))) p[type] = Number(value);
  return p;
}

function validZone(tz) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Wall-clock time in a zone -> epoch ms. Two correction passes handle DST edges.
function zonedToUtc(y, mo, d, h, mi, timeZone) {
  if (!timeZone) return new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
  const target = Date.UTC(y, mo - 1, d, h, mi, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zoneParts(guess, timeZone);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += target - seen;
  }
  return guess;
}

function datePartsIn(ms, timeZone) {
  if (!timeZone) {
    const d = new Date(ms);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
  }
  return zoneParts(ms, timeZone);
}

// --- reset parsing --------------------------------------------------------------------

/**
 * When does the limit described in `text` reset? Returns a Date or null.
 * `eventTime` is when the message was produced. Strategies, in order:
 *   epoch after "|" or a resets_at/resetsAt key; a relative duration after "try again in",
 *   "resets in", "retry in", "wait"; a clock time after "resets", "reset at", "try again at",
 *   "until", "available at", optionally with a month and day and an IANA zone in parentheses.
 */
export function parseReset(text, eventTime = new Date()) {
  if (typeof text !== "string" || !text) return null;
  const ref = eventTime instanceof Date ? eventTime.getTime() : Number(eventTime);
  if (!Number.isFinite(ref)) return null;

  // 1. Epoch seconds (or ms) after a pipe or a resets key.
  const ep = text.match(/(?:\|\s*|resets_?at["']?\s*[:=]\s*["']?)(\d{10}(?:\d{3})?)(?!\d)/i);
  if (ep) {
    const n = Number(ep[1]);
    return new Date(ep[1].length === 13 ? n : n * 1000);
  }

  // 2. Relative duration.
  const rel = text.match(/(?:try again in|resets? in|retry in|retry after|wait)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*(?:and\s+)?)+)/i);
  if (rel) {
    let total = 0;
    for (const m of rel[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) {
      total += Number(m[1]) * UNIT_MS[m[2][0].toLowerCase()];
    }
    if (total > 0) return new Date(ref + total);
  }

  // 3. Clock time, with optional month/day and zone.
  const clock = text.match(
    /(?:resets?(?:\s+at)?|try again at|until|available (?:again )?at)\s+(?:on\s+)?(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+|UTC)\))?/i,
  );
  if (clock) {
    const [, mon, dayStr, hStr, mStr, ampm, zone] = clock;
    // A bare "resets 5" is not a time; demand am/pm or minutes.
    if (!ampm && mStr === undefined) return null;
    let hour = Number(hStr);
    const minute = mStr === undefined ? 0 : Number(mStr);
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      const pm = ampm.toLowerCase() === "pm";
      if (hour === 12) hour = pm ? 12 : 0;
      else if (pm) hour += 12;
    }
    if (hour > 23 || minute > 59) return null;
    const tz = zone && validZone(zone) ? zone : undefined;
    const today = datePartsIn(ref, tz);
    let year = today.year;
    let month = today.month;
    let day = today.day;
    if (mon) {
      month = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
      day = Number(dayStr);
    }
    let at = zonedToUtc(year, month, day, hour, minute, tz);
    if (mon) {
      // An explicit date in the past means next year (a December message about January).
      if (at <= ref - 86400000) at = zonedToUtc(year + 1, month, day, hour, minute, tz);
    } else if (at <= ref) {
      // A clock time at or before the event rolls to the next day.
      const next = datePartsIn(at + 36 * 3600000 - 12 * 3600000, tz); // calendar day after `at`
      at = zonedToUtc(next.year, next.month, next.day, hour, minute, tz);
      if (at <= ref) at += 86400000;
    }
    return new Date(at);
  }
  return null;
}

/**
 * Free-text verdict. `exitOk` + a long output can never be a limit (sleepytoken's guard: a
 * successful long run that merely mentions a limit is not one). Only the tail is checked.
 */
export function detectLimit(text, { eventTime = new Date(), exitOk = false, outputBytes = 0 } = {}) {
  if (typeof text !== "string" || !text) return null;
  if (exitOk && outputBytes > 4096) return null;
  const tail = text.length > 3000 ? text.slice(-3000) : text;
  const matched = matchLimit(tail);
  if (!matched) return null;
  const reset = parseReset(tail, eventTime);
  return { limited: true, matched, resets_at: reset ? reset.toISOString() : null, source: "text" };
}

/** One parsed stream-json object from `claude -p --output-format stream-json`. */
export function detectFromStreamEvent(obj, eventTime = new Date()) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.type === "rate_limit_event" || obj.rate_limit_info) {
    const info = obj.rate_limit_info || obj;
    const status = String(info.status || "").toLowerCase();
    if (status && status !== "rejected") return null;
    const at = Number(info.resetsAt ?? info.resets_at);
    return {
      limited: true,
      matched: "rate_limit_event",
      resets_at: Number.isFinite(at) && at > 0 ? new Date(at > 1e12 ? at : at * 1000).toISOString() : null,
      type: info.rateLimitType || info.rate_limit_type || null,
      source: "stream",
    };
  }
  if (obj.type === "system" && obj.subtype === "api_retry" && String(obj.error) === "rate_limit") {
    // Still retrying: only a limit once the retries are spent.
    if (Number(obj.attempt) >= Number(obj.max_retries) && Number(obj.max_retries) > 0) {
      return { limited: true, matched: "api_retry exhausted", resets_at: null, type: null, source: "stream" };
    }
    return null;
  }
  const isAssistantError = obj.type === "assistant" && (obj.error === "rate_limit" || obj.message?.error === "rate_limit");
  const isResultError = obj.type === "result" && obj.is_error;
  if (isAssistantError || isResultError || Number(obj.apiErrorStatus) === 429) {
    let text = typeof obj.result === "string" ? obj.result : "";
    const content = obj.message?.content;
    if (Array.isArray(content)) {
      for (const b of content) if (b && b.type === "text" && typeof b.text === "string") text += "\n" + b.text;
    }
    const verdict = detectLimit(text, { eventTime });
    if (verdict) return { ...verdict, type: null, source: "stream" };
    if (isAssistantError || Number(obj.apiErrorStatus) === 429) {
      return { limited: true, matched: "rate_limit error", resets_at: parseReset(text, eventTime)?.toISOString() ?? null, type: null, source: "stream" };
    }
  }
  return null;
}

/** When to wake: the parsed reset plus jitter, else a fixed fallback. */
export function wakeAt(resetsAtIso, { now = Date.now(), fallbackMinutes = 30, jitterSeconds = 90 } = {}) {
  const at = resetsAtIso ? Date.parse(resetsAtIso) : NaN;
  // at least one second, so the wake is always strictly after the reset, even when the time
  // is stored or compared at whole-second precision
  const jitter = 1000 + Math.floor(Math.random() * Math.max(0, jitterSeconds - 1) * 1000);
  if (Number.isFinite(at) && at > now) return new Date(at + jitter);
  return new Date(now + fallbackMinutes * 60000 + jitter);
}

// --- records on disk ---------------------------------------------------------------------

export function limitPath(runId) {
  const root = storeRoot();
  if (!runId) return join(root, "_rate_limit.json");
  return join(childDir(root, runId, "run-id"), "rate_limit.json");
}

export function readLimitRecord(runId, now = Date.now()) {
  const rec = readJsonOr(limitPath(runId), null);
  if (!rec || typeof rec !== "object") return null;
  const until = Date.parse(rec.wake_at || rec.resets_at || "");
  if (Number.isFinite(until) && until <= now) return { ...rec, expired: true };
  return rec;
}

export function writeLimitRecord(runId, { resets_at = null, type = null, source = "unknown", matched = null } = {}, now = Date.now()) {
  const rec = {
    hit_at: new Date(now).toISOString(),
    resets_at,
    wake_at: wakeAt(resets_at, { now }).toISOString(),
    type,
    source,
    matched,
  };
  writeJsonAtomic(limitPath(runId), rec);
  return rec;
}

export function clearLimitRecord(runId) {
  const p = limitPath(runId);
  if (existsSync(p)) unlinkSync(p);
}

// --- CLI -----------------------------------------------------------------------------------

function cli(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[++i] ?? "";
    else pos.push(rest[i]);
  }
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const runId = pos[0];
  if (runId && !isDir(join(storeRoot(), runId))) throw new Error(`run folder does not exist: ${runId}`);
  switch (cmd) {
    case "check": {
      const at = flags.at ? new Date(flags.at) : new Date();
      out(detectLimit(flags.text || "", { eventTime: at }) || { limited: false });
      return 0;
    }
    case "record":
      out(writeLimitRecord(runId, { resets_at: flags["resets-at"] || null, type: flags.type || null, source: flags.source || "cli" }));
      return 0;
    case "status":
      out(readLimitRecord(runId) || {});
      return 0;
    case "clear":
      clearLimitRecord(runId);
      out({ cleared: true });
      return 0;
    default:
      process.stderr.write("usage: node _limits.mjs check|record|status|clear [<run-id>] [flags]\n");
      return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    process.exit(cli(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
