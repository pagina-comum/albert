#!/usr/bin/env node
// _hook.mjs - a Claude Code hook that turns agent lifecycle into Albert trace spans.
// Zero dependencies. Configure it as an `async: true` command hook in user-level
// settings.json for SubagentStart, SubagentStop, PostToolUse and StopFailure (install.sh and
// the runner image do this). It never blocks Claude: every failure exits 0 silently.
//
// What it writes, into the run that owns the session's working directory:
//   SubagentStart   -> span start  type agent.run  span_id a-<agent_id>
//   SubagentStop    -> span end    with duration_ms (paired by span id)
//   PostToolUse     -> instant tool.used with duration_ms, only at telemetry verbose
//   StopFailure     -> a rate-limit record (matcher rate_limit) and run status sleeping
//
// Privacy: it reads ONLY the named metadata fields below from the hook input. It never reads
// tool_input, tool_response, prompt, last_assistant_message or any transcript, so no prompt
// or response text can reach the run store through it.
//
// Which run: ALBERT_RUN_ID (the dispatcher sets it per wake) or, failing that, the active run
// in index.json whose project_path is the hook's cwd.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appendRunEvent, findSpanStart, isSafeSegment, readJsonOr, readProgress, runDir, setRunStatus, storeRoot } from "./_store.mjs";
import { parseReset, writeLimitRecord } from "./_limits.mjs";

const ALLOWED = ["hook_event_name", "session_id", "cwd", "agent_id", "agent_type", "tool_name", "tool_use_id", "duration_ms", "matcher", "error", "error_type", "reason", "stop_reason"];

/** Copy only allowlisted scalar fields; anything else in the input is dropped unread. */
export function pick(input) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  for (const k of ALLOWED) {
    const v = input[k];
    if (typeof v === "string") out[k] = v.slice(0, 300);
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

function samePath(a, b) {
  const norm = (p) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

export function findRun(fields, env = process.env) {
  if (env.ALBERT_RUN_ID && isSafeSegment(env.ALBERT_RUN_ID)) return env.ALBERT_RUN_ID;
  if (!fields.cwd) return null;
  const index = readJsonOr(join(storeRoot(), "index.json"), null);
  if (!index || !Array.isArray(index.runs)) return null;
  const live = (r) => r && r.project_path && ["running", "queued", "sleeping"].includes(r.status) && samePath(r.project_path, fields.cwd);
  const active = index.runs.find((r) => r && r.id === index.active_run_id);
  if (live(active)) return active.id;
  const any = index.runs.filter(live);
  return any.length ? any[any.length - 1].id : null;
}

export function handle(input, env = process.env) {
  const f = pick(input);
  const runId = findRun(f, env);
  if (!runId) return null;
  const event = f.hook_event_name;
  const agentSpan = f.agent_id ? `a-${String(f.agent_id).replace(/[^A-Za-z0-9._-]/g, "")}` : null;
  if (event === "SubagentStart" && agentSpan) {
    return appendRunEvent(runId, {
      type: "agent.run",
      actor: f.agent_type || "subagent",
      target: "",
      phase: "start",
      span_id: agentSpan,
      parent_id: env.ALBERT_PARENT_SPAN || null,
      summary: `${f.agent_type || "subagent"} started`,
    });
  }
  if (event === "SubagentStop" && agentSpan) {
    const start = findSpanStart(join(runDir(runId), "events.jsonl"), agentSpan);
    const ev = {
      type: "agent.run",
      actor: start?.actor || f.agent_type || "subagent",
      target: start?.target || "",
      phase: "end",
      span_id: agentSpan,
      parent_id: start?.parent_id || null,
      span_status: "ok",
      summary: `${f.agent_type || start?.actor || "subagent"} finished`,
    };
    if (start) ev.duration_ms = Math.max(0, Date.now() - Date.parse(start.ts));
    return appendRunEvent(runId, ev);
  }
  if (event === "PostToolUse") {
    const level = env.ALBERT_TELEMETRY || readProgress(runId)?.telemetry || "summaries";
    if (level !== "verbose" || !f.tool_name) return null;
    return appendRunEvent(runId, {
      type: "tool.used",
      actor: f.agent_type || (agentSpan ? "subagent" : "controller"),
      target: f.tool_name,
      parent_id: agentSpan,
      duration_ms: f.duration_ms,
      summary: `${f.tool_name}${f.duration_ms !== undefined ? ` ${Math.round(f.duration_ms)}ms` : ""}`,
    });
  }
  if (event === "StopFailure") {
    const why = [f.error_type, f.error, f.reason, f.stop_reason, f.matcher].filter(Boolean).join(" ");
    if (!/rate[_ ]?limit|usage limit|429/i.test(why)) return null;
    const resetsAt = parseReset(why, new Date());
    const verdict = { resets_at: resetsAt ? resetsAt.toISOString() : null, type: "rate_limit", source: "hook", matched: "StopFailure rate_limit" };
    writeLimitRecord(null, verdict);
    const rec = writeLimitRecord(runId, verdict);
    setRunStatus(runId, "sleeping", { rate_limit: rec });
    return appendRunEvent(runId, { type: "run.sleeping", actor: "controller", target: "run", summary: `rate limited; sleeping until ${rec.wake_at}`, data: { wake_at: rec.wake_at } });
  }
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const raw = readFileSync(0, "utf8");
    handle(JSON.parse(raw || "{}"));
  } catch {
    // A hook must never break the session it observes.
  }
  process.exit(0);
}
