#!/usr/bin/env node
// _notify.mjs - notifications (in the console and by email) and email instructions. Zero
// dependencies. The dispatcher calls mailTick() every tick; the console only reads the feed,
// edits settings and queues a test message, because only the runner holds mail credentials.
//
// What it notices (scan, every tick, by reading boards and integration state):
//   needs_you     a card is waiting for you (each new ask once)
//   card_done     a card finished
//   card_blocked  the dispatcher blocked a card (a failed or stopped run, a missing folder)
//   sleeping      a run hit a usage limit and sleeps until the window resets
//   budget        a project or customer reached a weekly budget and launches stopped
//   sync_error    a GitHub or ClickUp sync failed
//   instruction   an emailed instruction is waiting for approval on Home
//   digest        a daily summary at the hour you choose
// Every event lands in the feed (notifications/outbox.json). Events whose kind is switched on
// in notifications.json are also emailed to the recipients there. The first scan only
// records what already exists, so switching notifications on never sends a flood.
//
// Replies: each email about a card carries "[albert <customer>/<project>/<card> k=<sig>]" in
// its subject, where sig is an HMAC of the card under a key only the runner knows
// (ALBERT_MAIL_SECRET, else a generated workspace/.mail-key). A reply from an allowed sender
// with a valid reference is applied as an answer to that card (_instruct.mjs). Other mail from
// allowed senders becomes a pending instruction that someone accepts on Home.
//
// Env (runner): ALBERT_SMTP_HOST, ALBERT_SMTP_PORT (587), ALBERT_SMTP_SECURE (starttls | tls |
// none), ALBERT_SMTP_USER, ALBERT_SMTP_PASS, ALBERT_MAIL_FROM, ALBERT_MAIL_TO (default
// recipients), ALBERT_IMAP_HOST, ALBERT_IMAP_PORT (993), ALBERT_IMAP_SECURE (tls | none),
// ALBERT_IMAP_USER / ALBERT_IMAP_PASS (default: the SMTP ones), ALBERT_IMAP_MAILBOX (INBOX),
// ALBERT_MAIL_POLL_SECONDS (120), ALBERT_MAIL_SECRET, ALBERT_CONSOLE_URL (links in emails).
//
// CLI:  node _notify.mjs scan | feed | settings | test | send-test-now

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readJsonOr, runDir, updateJson } from "./_store.mjs";
import { parseEvents } from "./_trace.mjs";
import { fetchNew, isAddress, parseMessage, sendMail, stripQuoted } from "./_mail.mjs";
import * as I from "./_instruct.mjs";
import * as P from "./_prs.mjs";
import * as W from "./_workspace.mjs";
import { brandFromEnv, tagAlternation } from "./_brand.mjs";

// The visible name (ALBERT_BRAND_NAME). Read once: the runner restarts to pick up a new .env.
const BRAND = brandFromEnv();
// Tags accepted in subjects: the current brand plus "albert", so replies to mail sent before
// a rename still land on their card.
const TAGS = tagAlternation(BRAND);

export const EVENT_KINDS = ["needs_you", "card_done", "card_blocked", "pr_opened", "ci_failed", "pr_merged", "agent_fail", "sleeping", "budget", "sync_error", "instruction", "digest"];
// Kinds that come from what one agent did, so the agent filter applies to them.
export const AGENT_KINDS = new Set(["agent_fail", "pr_opened"]);
const FEED_KEEP = 400;
const SEEN_DAYS = 21;
const MAX_ATTEMPTS = 3;
// Kinds whose email invites a reply that becomes an answer to the card.
const REPLYABLE = new Set(["needs_you", "card_blocked", "pr_opened", "ci_failed"]);

export const DEFAULT_SETTINGS = {
  email: {
    enabled: false,
    to: [],
    events: { needs_you: true, card_done: true, card_blocked: true, pr_opened: true, ci_failed: true, pr_merged: true, agent_fail: false, sleeping: false, budget: true, sync_error: true, instruction: true, digest: true },
    // empty means every project and every agent; otherwise only these get email
    projects: [],
    agents: [],
    digest_hour: 8,
    timezone: "UTC",
  },
  // new_mail: "approve" (an email that is not a reply waits on Home) or "direct" (an email
  // tagged with a project, from an allowed sender who authenticated, becomes a card at once)
  inbound: { enabled: false, allow_from: [], new_mail: "approve" },
};

const settingsFile = () => join(W.root(), "notifications.json");
const dir = () => join(W.root(), "notifications");
const feedFile = () => join(dir(), "outbox.json");
const seenFile = () => join(dir(), "seen.json");

function ensureDir() {
  mkdirSync(dir(), { recursive: true });
}

// --- settings ------------------------------------------------------------------------------

export function readSettings() {
  const r = readJsonOr(settingsFile(), {}) || {};
  const email = { ...DEFAULT_SETTINGS.email, ...(r.email || {}) };
  email.events = { ...DEFAULT_SETTINGS.email.events, ...(r.email?.events || {}) };
  const inbound = { ...DEFAULT_SETTINGS.inbound, ...(r.inbound || {}) };
  return { email, inbound };
}

const addrList = (v, max) => {
  const list = (Array.isArray(v) ? v : String(v || "").split(/[,;\s]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((x) => !isAddress(x));
  if (bad.length) throw new Error(`not an email address: ${bad[0]}`);
  if (list.length > max) throw new Error(`at most ${max} addresses`);
  return [...new Set(list)];
};

/** Validated partial update: { email: {enabled, to, events, digest_hour, timezone}, inbound: {enabled, allow_from} }. */
export function setSettings(patch = {}) {
  const cur = readSettings();
  const e = patch.email || {};
  const n = patch.inbound || {};
  if (e.enabled !== undefined) cur.email.enabled = e.enabled === true || e.enabled === "true";
  if (e.to !== undefined) cur.email.to = addrList(e.to, 10);
  if (e.events && typeof e.events === "object") {
    for (const [k, v] of Object.entries(e.events)) {
      if (!EVENT_KINDS.includes(k)) throw new Error(`unknown event ${k}; events are ${EVENT_KINDS.join(", ")}`);
      cur.email.events[k] = v === true || v === "true";
    }
  }
  if (e.digest_hour !== undefined) {
    const h = Number(e.digest_hour);
    if (!Number.isInteger(h) || h < 0 || h > 23) throw new Error("digest_hour must be 0 to 23");
    cur.email.digest_hour = h;
  }
  if (e.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: String(e.timezone) });
    } catch {
      throw new Error(`unknown time zone ${e.timezone}`);
    }
    cur.email.timezone = String(e.timezone);
  }
  if (e.projects !== undefined) {
    const list = (Array.isArray(e.projects) ? e.projects : String(e.projects || "").split(/[,\s]+/)).map((x) => String(x).trim()).filter(Boolean);
    for (const x of list) {
      const [c, pr, extra] = x.split("/");
      if (!c || !pr || extra !== undefined || !W.getProject(c, pr)) throw new Error(`no such project: ${x} (write customer/project)`);
    }
    if (list.length > 50) throw new Error("at most 50 projects");
    cur.email.projects = [...new Set(list)];
  }
  if (e.agents !== undefined) {
    const list = (Array.isArray(e.agents) ? e.agents : String(e.agents || "").split(/[,\s]+/)).map((x) => canonAgent(String(x).trim())).filter(Boolean);
    for (const x of list) if (!/^[A-Za-z0-9._-]{1,80}$/.test(x)) throw new Error(`not an agent name: ${x}`);
    if (list.length > 50) throw new Error("at most 50 agents");
    cur.email.agents = [...new Set(list)];
  }
  if (n.enabled !== undefined) cur.inbound.enabled = n.enabled === true || n.enabled === "true";
  if (n.allow_from !== undefined) cur.inbound.allow_from = addrList(n.allow_from, 20);
  if (n.new_mail !== undefined) {
    if (!["approve", "direct"].includes(n.new_mail)) throw new Error("new_mail must be approve or direct");
    cur.inbound.new_mail = n.new_mail;
  }
  mkdirSync(W.root(), { recursive: true });
  updateJson(settingsFile(), {}, () => cur);
  return cur;
}

/**
 * The runner's mail settings from the environment. ALBERT_GMAIL_ADDRESS plus
 * ALBERT_GMAIL_APP_PASSWORD is the short way: it fills in Gmail's SMTP and IMAP servers and an
 * inbox address with a +tag (you+albert@gmail.com) that replies and instructions go to, so
 * Albert reads only those even in your own inbox. Any ALBERT_SMTP_* or ALBERT_IMAP_* variable
 * still overrides the preset.
 */
export function mailConfigFromEnv(env = process.env) {
  const gmail = isAddress(env.ALBERT_GMAIL_ADDRESS) ? String(env.ALBERT_GMAIL_ADDRESS).trim().toLowerCase() : "";
  // Google shows app passwords as four groups of four letters; spaces are not part of it.
  const gpass = String(env.ALBERT_GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  const smtpUser = env.ALBERT_SMTP_USER || gmail;
  const smtpPass = env.ALBERT_SMTP_PASS || gpass;
  const smtpHost = env.ALBERT_SMTP_HOST || (gmail ? "smtp.gmail.com" : "");
  const imapHost = env.ALBERT_IMAP_HOST || (gmail ? "imap.gmail.com" : "");
  const tag = String(env.ALBERT_GMAIL_TAG ?? "albert").trim().toLowerCase();
  const plus = gmail && /^[a-z0-9._-]{1,30}$/.test(tag) && tag !== "none" ? gmail.replace("@", `+${tag}@`) : "";
  const inbox = isAddress(env.ALBERT_MAIL_INBOX) ? String(env.ALBERT_MAIL_INBOX).trim().toLowerCase() : plus;
  const defaultTo = String(env.ALBERT_MAIL_TO || "").split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(isAddress);
  return {
    provider: gmail && !env.ALBERT_SMTP_HOST ? "gmail" : smtpHost ? "smtp" : null,
    smtp: smtpHost ? {
      host: smtpHost,
      port: Number(env.ALBERT_SMTP_PORT) || (gmail && !env.ALBERT_SMTP_HOST ? 587 : undefined),
      secure: env.ALBERT_SMTP_SECURE || (gmail && !env.ALBERT_SMTP_HOST ? "starttls" : undefined),
      user: smtpUser,
      pass: smtpPass,
      rejectUnauthorized: env.ALBERT_SMTP_TLS_VERIFY !== "false",
    } : null,
    imap: imapHost ? {
      host: imapHost,
      port: Number(env.ALBERT_IMAP_PORT) || undefined,
      secure: env.ALBERT_IMAP_SECURE || undefined,
      user: env.ALBERT_IMAP_USER || smtpUser,
      pass: env.ALBERT_IMAP_PASS || smtpPass,
      mailbox: env.ALBERT_IMAP_MAILBOX || "INBOX",
      rejectUnauthorized: env.ALBERT_IMAP_TLS_VERIFY !== "false",
    } : null,
    from: env.ALBERT_MAIL_FROM || (isAddress(smtpUser) ? smtpUser : ""),
    fromName: String(env.ALBERT_MAIL_FROM_NAME || brandFromEnv(env).name).replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 40),
    // Where replies and emailed instructions go (Reply-To); when set, only mail addressed
    // there is read, so sharing the inbox with the owner's own mail is safe.
    inbox: inbox || null,
    defaultTo: defaultTo.length ? defaultTo : gmail ? [gmail] : [],
    pollSeconds: Number(env.ALBERT_MAIL_POLL_SECONDS) || 120,
    consoleUrl: (env.ALBERT_CONSOLE_URL || "http://127.0.0.1:4400").replace(/\/+$/, ""),
    secret: env.ALBERT_MAIL_SECRET || "",
  };
}

/** What the console may show about mail: never a host's password, only what is configured. */
export function mailStatus(config) {
  return {
    provider: config.provider || null,
    smtp: !!config.smtp,
    imap: !!config.imap,
    from: config.from || null,
    inbox: config.inbox || null,
    poll_seconds: config.pollSeconds,
  };
}

// --- signed card references ----------------------------------------------------------------

export function mailKey(config = mailConfigFromEnv()) {
  if (config.secret) return config.secret;
  const f = join(W.root(), ".mail-key");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  mkdirSync(W.root(), { recursive: true });
  const k = randomBytes(24).toString("hex");
  writeFileSync(f, k + "\n", { mode: 0o600 });
  try {
    chmodSync(f, 0o600);
  } catch {
    // Windows ignores modes; the workspace folder is the user's own
  }
  return k;
}

const sig = (key, c, p, id) => createHmac("sha256", key).update(`${c}/${p}/${id}`).digest("hex").slice(0, 12);

export function subjectRef(c, p, id, key) {
  return `[${BRAND.tag} ${c}/${p}/${id} k=${sig(key, c, p, id)}]`;
}

/** { customer, project, card, valid } for a subject carrying a reference, else null. */
export function parseRef(subject, key) {
  const m = String(subject || "").match(new RegExp(`\\[(?:${TAGS}) ([A-Za-z0-9._-]+)\\/([A-Za-z0-9._-]+)\\/([A-Za-z0-9._@:-]+) k=([0-9a-f]{12})\\]`, "i"));
  if (!m) return null;
  const want = Buffer.from(sig(key, m[1], m[2], m[3]));
  const got = Buffer.from(m[4]);
  return { customer: m[1], project: m[2], card: m[3], valid: want.length === got.length && timingSafeEqual(want, got) };
}

// --- the feed ------------------------------------------------------------------------------

export function readFeed() {
  const r = readJsonOr(feedFile(), null);
  return Array.isArray(r?.items) ? r.items : [];
}

/** Newest first. */
export function listFeed({ limit = 30 } = {}) {
  return readFeed().slice(-limit).reverse();
}

function saveFeed(fn) {
  ensureDir();
  let out;
  updateJson(feedFile(), { items: [] }, (doc) => {
    const items = Array.isArray(doc?.items) ? doc.items : [];
    out = fn(items);
    while (items.length > FEED_KEEP) {
      const i = items.findIndex((x) => x.email !== "queued");
      if (i < 0) break;
      items.splice(i, 1);
    }
    return { items };
  });
  return out;
}

// The orchestrator writes events as controller or chief; people know it by one name.
const canonAgent = (a) => (["controller", "chief", "orchestrator"].includes(a) ? "albert" : a);

/** Whether a feed item should also be emailed: the kind is on, and it is in scope. */
export function emailWanted(settings, kind, ref = null) {
  if (kind === "test") return true;
  const e = settings.email;
  if (!(e.enabled && e.events[kind])) return false;
  const projects = e.projects || [];
  if (projects.length && ref?.customer && ref?.project && !projects.includes(`${ref.customer}/${ref.project}`)) return false;
  const agents = e.agents || [];
  if (agents.length && AGENT_KINDS.has(kind) && ref?.agent && !agents.includes(ref.agent)) return false;
  return true;
}

function enqueue(events, settings) {
  if (!events.length) return [];
  return saveFeed((items) => {
    const added = [];
    for (const ev of events) {
      const item = {
        id: `N-${Date.now().toString(36)}${randomBytes(2).toString("hex")}`,
        ts: new Date().toISOString(),
        kind: ev.kind,
        key: ev.key,
        title: String(ev.title).slice(0, 200),
        text: String(ev.text || "").slice(0, 6000),
        ref: ev.ref || null,
        email: emailWanted(settings, ev.kind, ev.ref) ? "queued" : "off",
        attempts: 0,
      };
      items.push(item);
      added.push(item);
    }
    return added;
  });
}

/** The console's TEST EMAIL button: one queued message the runner sends on its next tick. */
export function queueTest(by = "console") {
  const [item] = enqueue([{
    kind: "test",
    key: `test:${Date.now()}`,
    title: "Test email from Albert",
    text: `This is a test sent from the Albert runner, asked for by the ${by}. If you can read it, email notifications work.`,
  }], readSettings());
  return item;
}

// --- scanning ------------------------------------------------------------------------------

const shortHash = (s) => createHmac("sha256", "albert").update(String(s)).digest("hex").slice(0, 10);
const RECENT_MS = 48 * 3600 * 1000;

function lastMoveTo(card, col) {
  const h = (card.history || []).filter((x) => x.to === col && x.from !== col);
  return h.length ? h[h.length - 1] : null;
}

function isoWeek(ms) {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

function localParts(ms, tz) {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  } catch {
    const d = new Date(ms);
    return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
  }
}

function cardLink(config, c, p) {
  return `${config.consoleUrl}/ (Board: ${c} / ${p})`;
}

/** Everything that deserves a notification right now, each with a stable key. */
export function detect({ now = Date.now(), config = mailConfigFromEnv() } = {}) {
  const out = [];
  const ws = W.loadWorkspace();
  const names = new Map(ws.customers.map((c) => [c.id, (W.getCustomer(c.id) || {}).name || c.id]));
  for (const p of ws.projects) {
    const where = `${names.get(p.customer) || p.customer} / ${p.name || p.id}`;
    const board = W.readBoard(p.customer, p.id);
    for (const card of board.cards || []) {
      const ref = { customer: p.customer, project: p.id, card: card.id, run: card.active_run_id || null };
      if (card.column === "needs_you" && W.isQuestions(card)) {
        // A todo from the product owner: the questions themselves, answerable by reply.
        out.push({
          kind: "needs_you",
          key: `needs_you:${p.customer}/${p.id}/${card.id}:${shortHash(card.ask || "")}`,
          title: `Questions for you: ${card.title}`,
          ref,
          text: [
            `The Product Owner has questions for you before it plans ${where}.`,
            "",
            ...(card.orientation ? ["Its orientation:", card.orientation, ""] : []),
            W.questionsText(card),
            "",
            "Reply to this email with numbered answers (1. ..., 2. ...). Reply \"go with your suggestions\"",
            "to take its suggestions for every question you leave out. When none is left open, your",
            `answers go back to the Product Owner, who then writes the backlog. Keep the [${BRAND.tag} ...] reference in the subject.`,
            `Console: ${cardLink(config, p.customer, p.id)}`,
          ].join("\n"),
        });
      } else if (card.column === "needs_you") {
        out.push({
          kind: "needs_you",
          key: `needs_you:${p.customer}/${p.id}/${card.id}:${shortHash(card.ask || "")}`,
          title: `Needs you: ${card.title}`,
          ref,
          text: [
            `${card.id} in ${where} is waiting for you.`,
            "",
            `Ask: ${card.ask || "(the run did not say; open the card)"}`,
            "",
            `Card: ${card.title}`,
            `Goal: ${String(card.goal || "").slice(0, 600)}`,
            "",
            "Reply to this email to answer. Your reply is added to the card and handed to its run; a run",
            `paused at a checkpoint resumes. Keep the [${BRAND.tag} ...] reference in the subject.`,
            `Console: ${cardLink(config, p.customer, p.id)}`,
          ].join("\n"),
        });
      }
      const done = card.column === "done" && lastMoveTo(card, "done");
      if (done && now - Date.parse(done.ts) < RECENT_MS) {
        out.push({
          kind: "card_done",
          key: `done:${p.customer}/${p.id}/${card.id}:${done.ts}`,
          title: `Done: ${card.title}`,
          ref,
          text: `${card.id} in ${where} is done.\n\n${done.note ? `${done.note}\n\n` : ""}Card: ${card.title}\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
      }
      const blocked = card.column === "blocked" && lastMoveTo(card, "blocked");
      if (blocked && blocked.by === "dispatcher" && now - Date.parse(blocked.ts) < RECENT_MS) {
        out.push({
          kind: "card_blocked",
          key: `blocked:${p.customer}/${p.id}/${card.id}:${blocked.ts}`,
          title: `Blocked: ${card.title}`,
          ref,
          text: `${card.id} in ${where} was blocked by the dispatcher.\n\nWhy: ${blocked.note || card.last_run_status || "see the card"}\n\nCard: ${card.title}\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
      }
      if (card.sleeping_until) {
        out.push({
          kind: "sleeping",
          key: `sleep:${p.customer}/${p.id}/${card.id}:${card.sleeping_until}`,
          title: `Usage limit: ${card.title} sleeps until ${card.sleeping_until.slice(11, 16)} UTC`,
          ref,
          text: `The run for ${card.id} in ${where} hit a usage limit. It sleeps until ${card.sleeping_until} and then resumes the same chunk; nothing is lost.`,
        });
      }
      if (card.column === "ready" && card.ask && /budget reached/.test(card.ask)) {
        out.push({
          kind: "budget",
          key: `budget:${p.customer}/${p.id}:${isoWeek(now)}:${card.ask.replace(/\s*\(.*\)$/, "")}`,
          title: `Budget reached in ${where}`,
          ref: { customer: p.customer, project: p.id },
          text: `The dispatcher stopped starting cards in ${where}: ${card.ask}.\n\nRaise the budget or wait for next week in the COSTS view.\nConsole: ${config.consoleUrl}/`,
        });
      }
    }
    for (const ev of runEvents(p, board, where, now, config)) out.push(ev);
    for (const ev of prEvents(p, board, where, now, config)) out.push(ev);
    const integ = W.readIntegrations(p.customer, p.id);
    for (const k of W.INTEGRATIONS) {
      const last = integ.last_sync?.[k];
      if (integ[k]?.enabled && last && last.ok === false) {
        out.push({
          kind: "sync_error",
          key: `sync:${p.customer}/${p.id}/${k}:${shortHash(last.error)}`,
          title: `${k === "github" ? "GitHub" : "ClickUp"} sync failing in ${where}`,
          ref: { customer: p.customer, project: p.id },
          text: `The last ${k} sync for ${where} failed: ${last.error}\n\nFix it on the project's board (the sync chip).`,
        });
      }
    }
    const lp = integ.last_publish;
    if (integ.wiki?.enabled && lp && lp.ok === false && lp.gave_up) {
      out.push({
        kind: "sync_error",
        key: `wiki:${p.customer}/${p.id}/${lp.card}:${shortHash(lp.error)}`,
        title: `Wiki publish failed in ${where}`,
        ref: { customer: p.customer, project: p.id, card: lp.card },
        text: `The documenter's pages for card ${lp.card} could not be published after ${lp.attempts} tries: ${lp.error}\n\nFix the wiki settings in CONFIG > Integrations, then press PUBLISH AGAIN under CONFIG > Integrations > Wiki.\nConsole: ${config.consoleUrl}/`,
      });
    }
  }
  for (const it of I.listInstructions({ status: "pending", limit: 50 })) {
    out.push({
      kind: "instruction",
      key: `instruction:${it.id}`,
      title: `Instruction waiting for approval: ${String(it.subject || it.text).slice(0, 80)}`,
      ref: { instruction: it.id },
      text: `An email from ${it.from} arrived as an instruction and waits for you on the console's Home:\n\n${it.text.slice(0, 1500)}\n\nAccept it there (choose the project) or reject it.\nConsole: ${config.consoleUrl}/`,
    });
  }
  return out;
}

// Pull requests the watcher (_prs.mjs) recorded on cards: opened, CI failed, merged. The
// first two are replyable: the reply's first line is APPROVE, CLOSE, FIX or your feedback.
const PR_HELP = [
  "Reply to this email to act on it. The first line of your reply decides:",
  "  APPROVE   merge it (when no check failed or is still running)",
  "  CLOSE     close it without merging",
  "  FIX       send it back to the team to make the checks pass",
  "  anything else is review feedback: posted on the pull request and handed to the team,",
  "  who push the change to the same branch.",
].join("\n");

function prEvents(p, board, where, now, config) {
  const out = [];
  for (const card of board.cards || []) {
    for (const pr of card.prs || []) {
      const ref = { customer: p.customer, project: p.id, card: card.id, run: pr.run_id || null, pr: pr.number };
      const head = `#${pr.number} ${pr.title || card.title}\n${pr.url}\n${pr.branch} -> ${pr.base}`;
      if (pr.state === "open") {
        out.push({
          kind: "pr_opened",
          key: `pr:${pr.repository}#${pr.number}`,
          title: `Pull request #${pr.number} to review: ${card.title}`,
          ref,
          text: `${card.id} in ${where} opened a pull request${pr.draft ? " (draft)" : ""}.\n\n${head}\n\n${PR_HELP}\n\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
        if (pr.checks === "failure") {
          out.push({
            kind: "ci_failed",
            key: `ci:${pr.repository}#${pr.number}:${pr.head_sha || ""}`,
            title: `Checks failed on #${pr.number}: ${card.title}`,
            ref,
            text: `Checks failed on a pull request from ${card.id} in ${where}: ${(pr.failed_checks || []).join(", ") || "see the pull request"}.\n\n${head}\n\n${PR_HELP}\n\nConsole: ${cardLink(config, p.customer, p.id)}`,
          });
        }
      } else if (pr.state === "merged" && pr.merged_at && now - Date.parse(pr.merged_at) < RECENT_MS) {
        out.push({
          kind: "pr_merged",
          key: `merged:${pr.repository}#${pr.number}`,
          title: `Merged #${pr.number}: ${card.title}`,
          ref: { customer: p.customer, project: p.id, card: card.id },
          text: `#${pr.number} from ${card.id} in ${where} was merged into ${pr.base}.\n${pr.url}\n\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
      }
    }
  }
  return out;
}

const FAIL_RE = /\bFAIL\b/;
const RESULT_TYPE = /(\.result|^verdict|\.verdict)$/;

/**
 * What agents did in this project's recent runs: a pull request opened, and an agent's work
 * that failed (a FAIL verdict or a span that ended in failure). Only the last runs of each
 * card are read, and only their recent events.
 */
function runEvents(p, board, where, now, config) {
  const out = [];
  const runs = new Map();
  for (const card of board.cards || []) {
    for (const id of [...(card.run_ids || []).slice(-2), card.active_run_id]) if (id) runs.set(id, card);
  }
  for (const [runId, card] of runs) {
    let text = "";
    try {
      text = readFileSync(join(runDir(runId), "events.jsonl"), "utf8");
    } catch {
      continue;
    }
    for (const e of parseEvents(text)) {
      const ts = Date.parse(e.ts || "");
      if (!(now - ts < RECENT_MS)) continue;
      const agent = canonAgent(String(e.actor || ""));
      const ref = { customer: p.customer, project: p.id, card: card.id, run: runId, agent };
      if (e.type === "pr.opened" && (card.prs || []).length) continue; // the watcher reports it, with its number
      if (e.type === "pr.opened") {
        out.push({
          kind: "pr_opened",
          key: `pr:${runId}:${e.ts}`,
          title: `Pull request opened: ${card.title}`,
          ref,
          text: `${card.id} in ${where} opened a pull request${e.target && e.target !== "run" ? ` against ${e.target}` : ""}.\n\n${e.summary || ""}\n\nCard: ${card.title}\nRun: ${runId}\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
      } else if ((e.phase === "end" && e.span_status === "fail") || (e.phase !== "end" && RESULT_TYPE.test(String(e.type)) && FAIL_RE.test(String(e.summary || "")))) {
        out.push({
          kind: "agent_fail",
          key: `fail:${runId}:${e.span_id || ""}:${e.ts}:${agent}`,
          title: `${agent} reported a failure: ${card.title}`,
          ref,
          text: `${agent} reported a failure in ${card.id} (${where}).\n\n${e.summary || e.type}${e.task_id ? `\nTask: ${e.task_id}` : ""}\n\nThe run retries or escalates on its own; this is for your information. Audit the agent in the console (OPS > AUDIT).\nRun: ${runId}\nConsole: ${cardLink(config, p.customer, p.id)}`,
        });
      }
    }
  }
  return out;
}

/** Find new events, add them to the feed (and the email queue). The first scan only baselines. */
export async function scan({ now = Date.now(), config = mailConfigFromEnv(), settings = readSettings() } = {}) {
  ensureDir();
  const events = detect({ now, config });
  const firstScan = !existsSync(seenFile());
  const fresh = [];
  updateJson(seenFile(), { keys: {} }, (doc) => {
    const keys = doc?.keys && typeof doc.keys === "object" ? doc.keys : {};
    const cutoff = now - SEEN_DAYS * 86400000;
    for (const [k, ts] of Object.entries(keys)) if (Date.parse(ts) < cutoff) delete keys[k];
    for (const ev of events) {
      if (keys[ev.key]) continue;
      keys[ev.key] = new Date(now).toISOString();
      if (!firstScan) fresh.push(ev);
    }
    const local = localParts(now, settings.email.timezone);
    const digestKey = `digest:${local.day}`;
    if (!keys[digestKey] && local.hour >= settings.email.digest_hour) {
      keys[digestKey] = new Date(now).toISOString();
      if (!firstScan) fresh.push({ kind: "digest", key: digestKey, title: `${BRAND.name} daily summary for ${local.day}`, text: null });
    }
    return { keys };
  });
  for (const ev of fresh) if (ev.kind === "digest") ev.text = await digestText({ now, config });
  return enqueue(fresh, settings);
}

async function digestText({ now, config }) {
  const H = await import("./_home.mjs");
  const h = H.buildHome({ now });
  const money = (x) => `$${(x || 0).toFixed(2)}`;
  const lines = [
    `Albert summary, ${new Date(now).toUTCString()}`,
    "",
    `Customers ${h.totals.customers}, projects ${h.totals.projects}. Cards: ${h.totals.needs_you} need you, ${h.totals.ready} ready, ${h.totals.in_progress} in progress, ${h.totals.backlog} in backlog, ${h.totals.done_week} done this week.`,
    `Spend: today ${money(h.spend.today.cost)} (${h.spend.today.tokens} tokens), last 7 days ${money(h.spend.week.cost)} (${h.spend.week.tokens} tokens).`,
    "",
  ];
  if (h.needs_you.length) {
    lines.push("Waiting for you:");
    for (const n of h.needs_you.slice(0, 10)) lines.push(`  - ${n.customer}/${n.project} ${n.card}: ${n.title} (${n.ask || "open the card"})`);
    lines.push("");
  }
  if (h.working.length) {
    lines.push("Working now:");
    for (const w of h.working.slice(0, 10)) lines.push(`  - ${w.customer || "?"}/${w.project || "?"} ${w.card || w.run_id}: ${w.status}${w.actors.length ? `, ${w.actors.join(", ")}` : ""}`);
    lines.push("");
  }
  if (h.alerts.length) {
    lines.push("Needs attention:");
    for (const a of h.alerts.slice(0, 10)) lines.push(`  - ${a.text}`);
    lines.push("");
  }
  if (h.upcoming.length) {
    lines.push("Coming up:");
    for (const u of h.upcoming.slice(0, 5)) lines.push(`  - ${u.next_run_at.slice(0, 16).replace("T", " ")} UTC ${u.customer}/${u.project}: ${u.title}`);
    lines.push("");
  }
  lines.push(`Console: ${config.consoleUrl}/`);
  return lines.join("\n");
}

// --- delivery ------------------------------------------------------------------------------

/** Email queued feed items. Without SMTP they fail with the reason, so Home can say so. */
export async function deliver({ config = mailConfigFromEnv(), settings = readSettings(), now = Date.now(), send = sendMail, log = () => {}, max = 20 } = {}) {
  const queued = readFeed().filter((x) => x.email === "queued" && (!x.next_attempt_at || Date.parse(x.next_attempt_at) <= now)).slice(0, max);
  if (!queued.length) return { sent: 0, failed: 0 };
  const to = settings.email.to.length ? settings.email.to : config.defaultTo;
  // Emails about a card carry its signed reference, so a reply can be matched to the card.
  const key = config.smtp && to.length ? mailKey(config) : null;
  let sent = 0;
  let failed = 0;
  for (const item of queued) {
    let patch;
    if (!config.smtp) patch = { email: "failed", error: "email is not set up in the runner: set ALBERT_GMAIL_ADDRESS and ALBERT_GMAIL_APP_PASSWORD (or ALBERT_SMTP_HOST)" };
    else if (!to.length) patch = { email: "failed", error: "no recipients: add them on Home or set ALBERT_MAIL_TO" };
    else {
      try {
        const r = await send({ ...config.smtp }, {
          from: config.fromName ? `${config.fromName} <${config.from}>` : config.from,
          to,
          replyTo: config.inbox || undefined,
          subject: `[${BRAND.name}] ${item.title}${item.ref?.card && REPLYABLE.has(item.kind) ? ` ${subjectRef(item.ref.customer, item.ref.project, item.ref.pr ? `${item.ref.card}@pr${item.ref.pr}` : item.ref.card, key)}` : ""}`,
          text: item.text || item.title,
          headers: { "X-Albert-Kind": item.kind },
        });
        patch = { email: "sent", sent_at: new Date(now).toISOString(), message_id: r?.id || null, error: null };
        sent += 1;
      } catch (e) {
        const attempts = (item.attempts || 0) + 1;
        patch = attempts >= MAX_ATTEMPTS
          ? { email: "failed", attempts, error: String(e.message).slice(0, 300) }
          : { attempts, error: String(e.message).slice(0, 300), next_attempt_at: new Date(now + attempts * 5 * 60000).toISOString() };
        log(`email ${item.id}: ${e.message}`);
      }
    }
    if (patch.email === "failed") failed += 1;
    saveFeed((items) => {
      const x = items.find((y) => y.id === item.id);
      if (x) Object.assign(x, patch);
    });
  }
  return { sent, failed };
}

// --- inbound -------------------------------------------------------------------------------

/**
 * Turn one parsed email into an instruction. Allowed senders only; a valid card reference is
 * applied as an answer, anything else waits for approval. Returns the instruction or null.
 */
export function ingest(msg, { settings = readSettings(), config = mailConfigFromEnv(), key = mailKey(config) } = {}) {
  const allowed = settings.inbound.allow_from.length ? settings.inbound.allow_from : settings.email.to.length ? settings.email.to : config.defaultTo;
  const base = { source: "email", from: msg.from, subject: msg.subject, message_id: msg.message_id || null };
  // Albert's own notifications (they can land back in a shared Gmail inbox) and automatic
  // mail are never instructions. With an inbox address, only mail sent to it is read.
  if (msg.auto || msg.own) return null;
  if (config.inbox && Array.isArray(msg.recipients) && !msg.recipients.includes(config.inbox)) return null;
  if (!allowed.includes(msg.from)) return I.submitInstruction({ ...base, text: "(not kept: sender not allowed)", status: "rejected", result: "sender is not on the allowed list" }, { apply: false });
  if (/dmarc=fail|spf=fail|dkim=fail/.test(msg.auth_results || "")) {
    return I.submitInstruction({ ...base, text: "(not kept: failed sender authentication)", status: "rejected", result: "the receiving server marked this email as forged" }, { apply: false });
  }
  const text = stripQuoted(msg.text).slice(0, 4000) || msg.subject;
  if (!text) return null;
  const ref = parseRef(msg.subject, key);
  if (ref && !ref.valid) return I.submitInstruction({ ...base, text, status: "rejected", result: `the [${BRAND.tag} ...] reference in the subject is not one ${BRAND.name} sent` }, { apply: false });
  const prRef = ref && /@pr(\d+)$/.exec(ref.card);
  if (prRef) {
    // a reply about a pull request: APPROVE, CLOSE, FIX or feedback, carried out by the runner
    const cmd = P.parseCommand(text);
    const target = { customer: ref.customer, project: ref.project, card: ref.card.slice(0, prRef.index), pr: Number(prRef[1]) };
    if (["merge", "close"].includes(cmd.command) && !authenticated(msg)) {
      return I.submitInstruction({ ...base, text, status: "rejected", result: `${cmd.command === "merge" ? "merging" : "closing"} by email needs a sender the receiving server authenticated (SPF or DKIM pass)` }, { apply: false });
    }
    try {
      return I.queueCommand({ ...base, text: cmd.text, command: cmd.command, target });
    } catch (e) {
      return I.submitInstruction({ ...base, text, status: "rejected", result: e.message }, { apply: false });
    }
  }
  if (ref) {
    try {
      return I.submitInstruction({ ...base, text, action: "answer", target: ref }, { by: "email", apply: true });
    } catch (e) {
      return I.readInstructions().find((x) => x.message_id === base.message_id) || null;
    }
  }
  // "[amalia acme/shop] Add a sitemap" names the project; a word after it picks what happens:
  // ready (start it), backlog (the default), po (a message to the Product Owner).
  const m = String(msg.subject).match(new RegExp(`\\[(?:${TAGS}) ([A-Za-z0-9._-]+)\\/([A-Za-z0-9._-]+)(?:\\s+(ready|backlog|po|start))?\\]`, "i"));
  const target = m && W.getProject(m[1], m[2]) ? { customer: m[1], project: m[2] } : {};
  const word = m && m[3] ? m[3].toLowerCase() : "backlog";
  const action = word === "start" ? "ready" : word;
  const tagRe = new RegExp(`\\[(?:${TAGS}) [^\\]]*\\]\\s*`, "i");
  const subj = msg.subject ? msg.subject.replace(tagRe, "") : "";
  const body = subj && !text.startsWith(subj) ? `${subj}\n\n${text}` : text;
  // With new_mail "direct", a tagged email from an allowed sender who authenticated is applied
  // at once; otherwise it waits on Home for someone to accept it.
  const direct = settings.inbound.new_mail === "direct" && target.project && authenticated(msg);
  return I.submitInstruction({ ...base, text: body.trim(), action, target }, { apply: !!direct, by: "email" });
}

// The receiving server's verdict on the sender (Gmail adds Authentication-Results).
function authenticated(msg) {
  const a = String(msg.auth_results || "");
  return /\b(dkim|spf)=pass\b/i.test(a) && !/\b(dmarc|dkim|spf)=fail\b/i.test(a);
}

const inboxFile = () => join(dir(), "inbox.json");

/**
 * Read new mail since the saved position (notifications/inbox.json). The first poll only
 * records where the mailbox is, so mail from before inbound was turned on is never read.
 */
export async function pollInbox({ config = mailConfigFromEnv(), settings = readSettings(), fetch = fetchNew, log = () => {} } = {}) {
  if (!settings.inbound.enabled || !config.imap) return 0;
  const key = mailKey(config);
  const saved = readJsonOr(inboxFile(), {}) || {};
  const mailbox = `${config.imap.user}@${config.imap.host}/${config.imap.mailbox}`;
  const cursor = saved.mailbox === mailbox ? saved.cursor || null : null;
  const got = await fetch(config.imap, { max: 20, cursor, to: config.inbox });
  const messages = Array.isArray(got) ? got : got.messages || [];
  let n = 0;
  for (const m of messages) {
    try {
      if (ingest(parseMessage(m.raw), { settings, config, key })) n += 1;
    } catch (e) {
      log(`email ${m.uid}: ${e.message}`);
    }
  }
  if (!Array.isArray(got) && got.cursor) {
    mkdirSync(dir(), { recursive: true });
    updateJson(inboxFile(), {}, () => ({ mailbox, cursor: got.cursor, polled_at: new Date().toISOString(), baseline_at: got.baseline ? new Date().toISOString() : saved.baseline_at || null }));
  }
  return n;
}

/** The dispatcher's per-tick call: deliver answers, read mail, scan, send. Never throws. */
export async function mailTick({ now = Date.now(), config = mailConfigFromEnv(), state = {}, log = () => {}, send, fetch } = {}) {
  const status = { ...mailStatus(config), last_error: state.last_error || null, last_poll_at: state.last_poll_at || null, last_sent_at: state.last_sent_at || null };
  try {
    I.deliverPending({ log });
  } catch (e) {
    log(`instruction delivery: ${e.message}`);
  }
  const settings = readSettings();
  if (config.imap && settings.inbound.enabled && now - Date.parse(state.last_poll_at || 0) >= config.pollSeconds * 1000) {
    status.last_poll_at = new Date(now).toISOString();
    try {
      const n = await pollInbox({ config, settings, fetch, log });
      if (n) log(`email: ${n} instruction(s) received`);
      status.last_error = null;
    } catch (e) {
      status.last_error = `inbox: ${e.message}`;
      log(`email inbox: ${e.message}`);
    }
  }
  try {
    await scan({ now, config, settings });
    const r = await deliver({ config, settings, now, send, log });
    if (r.sent) status.last_sent_at = new Date(now).toISOString();
  } catch (e) {
    status.last_error = `notifications: ${e.message}`;
    log(`notifications: ${e.message}`);
  }
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const cmd = process.argv[2];
  const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  try {
    if (cmd === "scan") out(await scan());
    else if (cmd === "feed") out(listFeed({ limit: 50 }));
    else if (cmd === "settings") {
      // settings [--email on|off] [--to a,b] [--events needs_you,digest] [--digest-hour 8]
      //          [--timezone Europe/Lisbon] [--inbound on|off] [--allow-from a,b]
      //          [--projects acme/store,acme/widgets] [--agents loop-qa,code-reviewer]  (empty: all)
      //          [--new-mail approve|direct]
      const f = {};
      for (let i = 3; i < process.argv.length; i++) {
        const k = process.argv[i];
        if (k.startsWith("--")) f[k.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : "on";
      }
      const on = (v) => ["on", "true", "1", "yes"].includes(String(v).toLowerCase());
      const email = {}, inbound = {};
      if ("email" in f) email.enabled = on(f.email);
      if ("to" in f) email.to = f.to;
      if ("events" in f) {
        const want = new Set(String(f.events).split(",").map((x) => x.trim()).filter(Boolean));
        email.events = Object.fromEntries(EVENT_KINDS.map((k) => [k, want.has(k)]));
      }
      if ("digest-hour" in f) email.digest_hour = Number(f["digest-hour"]);
      if ("timezone" in f) email.timezone = f.timezone;
      if ("projects" in f) email.projects = f.projects === "on" ? [] : f.projects;
      if ("agents" in f) email.agents = f.agents === "on" ? [] : f.agents;
      if ("inbound" in f) inbound.enabled = on(f.inbound);
      if ("allow-from" in f) inbound.allow_from = f["allow-from"];
      if ("new-mail" in f) inbound.new_mail = f["new-mail"];
      const patch = {};
      if (Object.keys(email).length) patch.email = email;
      if (Object.keys(inbound).length) patch.inbound = inbound;
      out(Object.keys(patch).length ? setSettings(patch) : readSettings());
    }
    else if (cmd === "test") out(queueTest("command line"));
    else if (cmd === "send-test-now") {
      queueTest("command line");
      out(await deliver({ log: (m) => process.stderr.write(m + "\n") }));
    } else {
      process.stderr.write("usage: node _notify.mjs scan | feed | settings [--email on --to a@b ...] | test | send-test-now\n");
      process.exit(1);
    }
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
