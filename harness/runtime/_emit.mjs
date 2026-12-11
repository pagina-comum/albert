#!/usr/bin/env node
// _emit.mjs - append one event line to a run's events.jsonl in this store.
// Zero dependencies, Node builtins only, so the harness can call it from anywhere.
//
// Usage (all three forms write one JSON line to <store>/<run-id>/events.jsonl):
//
//   Instant event (the original form, unchanged):
//     node _emit.mjs <run-id> <type> <actor> <target> <summary> [jsonData]
//                    [--task <id>] [--iter <n>] [--chunk <id>] [--status <run-status>]
//                    [--parent <span-id>]
//
//   Span start: prints the new span id on stdout, so the caller can end it later.
//     node _emit.mjs span start <run-id> <type> <actor> <target> <summary> [jsonData]
//                    [--parent <span-id>] [--span <id>] [--task ..] [--iter ..] [--chunk ..]
//
//   Span end: copies type, actor, target and parent from the start line and adds duration.
//     node _emit.mjs span end <run-id> <span-id> [--result ok|fail|blocked|rate_limited]
//                    [--summary <text>] [--status <run-status>]
//
// Every event carries trace_id (= run id), span_id, parent_id (or null) and phase
// (instant | start | end). A span end carries span_status and duration_ms. The console
// pairs start and end to know exactly when an agent is working instead of guessing from a
// time window.
//
// --status also rewrites the run's status in BOTH index.json and progress.json in one shot.
// ALBERT_STORE_ROOT overrides the store root (tests, Docker).

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  childDir,
  findSpanStart,
  isDir,
  isSafeSegment,
  newId,
  projectFor,
  readJson,
  storeRoot,
  withLock,
  writeJsonAtomic,
} from "./_store.mjs";

const USAGE = [
  "usage:",
  "  node _emit.mjs <run-id> <type> <actor> <target> <summary> [jsonData] [--task <id>] [--iter <n>] [--chunk <id>] [--status <status>] [--parent <span-id>]",
  "  node _emit.mjs span start <run-id> <type> <actor> <target> <summary> [jsonData] [--parent <span-id>] [--span <id>] [flags]",
  "  node _emit.mjs span end <run-id> <span-id> [--result ok|fail|blocked|rate_limited] [--summary <text>] [--status <status>]",
].join("\n");

const SPAN_RESULTS = ["ok", "fail", "blocked", "rate_limited"];
const VALUE_FLAGS = new Set(["--task", "--iter", "--chunk", "--status", "--parent", "--span", "--result", "--summary"]);

function fail(msg) {
  process.stderr.write(msg + "\n");
  process.exit(1);
}

// --- argument parsing ---------------------------------------------------

const argv = process.argv.slice(2);
const positionals = [];
const flags = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUE_FLAGS.has(a)) {
    const v = argv[++i];
    if (v === undefined) fail(`missing value for ${a}`);
    flags[a.slice(2)] = v;
  } else if (a.startsWith("--")) {
    fail(`unknown flag ${a}\n${USAGE}`);
  } else {
    positionals.push(a);
  }
}

let mode = "instant";
if (positionals[0] === "span") {
  mode = positionals[1] === "start" ? "start" : positionals[1] === "end" ? "end" : null;
  if (!mode) fail(USAGE);
  positionals.splice(0, 2);
}

if (mode === "end") {
  if (positionals.length !== 2) fail(USAGE);
} else if (positionals.length < 5 || positionals.length > 6) {
  fail(USAGE);
}

const runId = positionals[0];
let iteration;
if (flags.iter !== undefined) {
  iteration = Number(flags.iter);
  if (!Number.isFinite(iteration)) fail(`--iter must be a number, got: ${flags.iter}`);
}
if (flags.result !== undefined && !SPAN_RESULTS.includes(flags.result)) {
  fail(`--result must be one of ${SPAN_RESULTS.join("|")}, got: ${flags.result}`);
}
for (const k of ["parent", "span"]) {
  if (flags[k] !== undefined && !isSafeSegment(flags[k])) fail(`--${k} must match [A-Za-z0-9._-]+`);
}

// --- locate the store and the run ----------------------------------------

const root = storeRoot();
let runDir;
try {
  runDir = childDir(root, runId, "run-id");
} catch (e) {
  fail(e.message);
}
if (!isDir(runDir)) fail(`run folder does not exist: ${runDir}`);

const { project, registered } = projectFor(root, runId);
if (!registered) {
  process.stderr.write(`warning: run ${runId} is not registered in index.json; derived project "${project}" from the run id\n`);
}

const eventsPath = join(runDir, "events.jsonl");
const progressPath = join(runDir, "progress.json");
const indexPath = join(root, "index.json");

// --- pre-validate the --status sync ---------------------------------------
// Read and validate BEFORE appending the event: exiting 1 after the append would make
// retrying callers duplicate the event line.
let progress = null;
if (flags.status !== undefined) {
  try {
    progress = readJson(progressPath);
  } catch (e) {
    fail(`cannot read progress.json for --status: ${e.message}`);
  }
}

// --- build the event ------------------------------------------------------

const now = new Date();
let event;

if (mode === "end") {
  const spanId = positionals[1];
  if (!isSafeSegment(spanId)) fail(`invalid span id: ${JSON.stringify(spanId)}`);
  const start = findSpanStart(eventsPath, spanId);
  const startedMs = start ? Date.parse(start.ts) : NaN;
  event = {
    ts: now.toISOString(),
    run_id: runId,
    project,
    type: start ? start.type : "span",
    actor: start ? start.actor : "",
    target: start ? start.target : "",
    trace_id: runId,
    span_id: spanId,
    parent_id: start ? start.parent_id ?? null : null,
    phase: "end",
    span_status: flags.result || "ok",
  };
  if (Number.isFinite(startedMs)) event.duration_ms = Math.max(0, now.getTime() - startedMs);
  if (start && start.task_id) event.task_id = start.task_id;
  if (start && start.chunk) event.chunk = start.chunk;
  if (start && start.iteration !== undefined) event.iteration = start.iteration;
  if (iteration !== undefined) event.iteration = iteration;
  event.summary = flags.summary !== undefined ? flags.summary : start ? start.summary : "";
  if (!start) event.orphan = true; // the start line was never written or fell off the scan window
} else {
  const [, type, actor, target, summary, jsonData] = positionals;
  let data;
  if (jsonData !== undefined) {
    try {
      data = JSON.parse(jsonData);
    } catch {
      fail(`jsonData is not valid JSON: ${jsonData}`);
    }
  }
  event = {
    ts: now.toISOString(),
    run_id: runId,
    project,
    type,
    actor,
    target,
    trace_id: runId,
    span_id: flags.span || newId(mode === "start" ? "s" : "e"),
    parent_id: flags.parent || null,
    phase: mode,
  };
  if (flags.task !== undefined) event.task_id = flags.task;
  if (flags.chunk !== undefined) event.chunk = flags.chunk;
  if (iteration !== undefined) event.iteration = iteration;
  event.summary = summary;
  if (data !== undefined) event.data = data;
}

try {
  appendFileSync(eventsPath, JSON.stringify(event) + "\n", "utf8");
} catch (e) {
  fail(`cannot append to events.jsonl: ${e.message}`);
}

// --- optional status sync (validated above, before the append) -------------

if (flags.status !== undefined) {
  try {
    progress.status = flags.status;
    writeJsonAtomic(progressPath, progress);
  } catch (e) {
    fail(`cannot update progress.json status: ${e.message}`);
  }
  try {
    withLock(`${indexPath}.lock`, () => {
      // Re-read under the lock: a copy parsed earlier may be stale, and writing it back
      // would revert whatever a concurrent _emit committed for a different run.
      let current;
      try {
        current = readJson(indexPath);
      } catch {
        return;
      }
      const entry = Array.isArray(current?.runs) ? current.runs.find((r) => r && r.id === runId) : null;
      if (!entry) return;
      entry.status = flags.status;
      writeJsonAtomic(indexPath, current);
    });
  } catch (e) {
    fail(`cannot update index.json status: ${e.message}`);
  }
}

if (mode === "start") process.stdout.write(event.span_id + "\n");
process.exit(0);
