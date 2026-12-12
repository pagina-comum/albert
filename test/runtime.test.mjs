// CLI-level tests for the run-store tools the harness calls: _emit, _inbox, _limits, _hook.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const bin = (name) => fileURLToPath(new URL(name, RUNTIME));
const node = (script, args, input) => spawnSync(process.execPath, [bin(script), ...args], { encoding: "utf8", input, env: process.env });

function seedRun(sb, runId = "r1") {
  const dir = join(sb.ALBERT_STORE_ROOT, runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "progress.json"), JSON.stringify({ run_id: runId, status: "running" }));
  writeFileSync(join(sb.ALBERT_STORE_ROOT, "index.json"), JSON.stringify({ active_run_id: runId, runs: [{ id: runId, project_path: sb.ALBERT_PROJECTS_DIR, status: "running" }] }));
  return dir;
}
const events = (dir) => readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("_emit: instant events keep the original shape plus trace fields", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    const r = node("_emit.mjs", ["r1", "task.started", "controller", "T1", "hello", '{"a":1}', "--task", "T1", "--iter", "2"]);
    assert.equal(r.status, 0, r.stderr);
    const [e] = events(dir);
    assert.equal(e.type, "task.started");
    assert.equal(e.trace_id, "r1");
    assert.equal(e.phase, "instant");
    assert.equal(e.parent_id, null);
    assert.equal(e.task_id, "T1");
    assert.equal(e.iteration, 2);
    assert.deepEqual(e.data, { a: 1 });
  } finally {
    sb.restore();
  }
});

test("_emit: span start prints an id and span end pairs with it", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    const start = node("_emit.mjs", ["span", "start", "r1", "chunk.run", "controller", "C1", "chunk C1", "--chunk", "C1"]);
    assert.equal(start.status, 0, start.stderr);
    const spanId = start.stdout.trim();
    assert.match(spanId, /^s/);
    const child = node("_emit.mjs", ["span", "start", "r1", "task.run", "loop-worker", "T1", "task", "--parent", spanId]);
    node("_emit.mjs", ["span", "end", "r1", child.stdout.trim(), "--result", "fail"]);
    const end = node("_emit.mjs", ["span", "end", "r1", spanId, "--result", "ok", "--status", "checkpoint"]);
    assert.equal(end.status, 0, end.stderr);
    const ev = events(dir);
    assert.equal(ev.length, 4);
    assert.equal(ev[1].parent_id, spanId);
    assert.equal(ev[2].span_status, "fail");
    assert.equal(ev[2].parent_id, spanId);
    assert.equal(ev[3].type, "chunk.run");
    assert.equal(ev[3].chunk, "C1");
    assert.ok(ev[3].duration_ms >= 0);
    assert.equal(JSON.parse(readFileSync(join(dir, "progress.json"))).status, "checkpoint");
    assert.equal(JSON.parse(readFileSync(join(sb.ALBERT_STORE_ROOT, "index.json"))).runs[0].status, "checkpoint");
  } finally {
    sb.restore();
  }
});

test("_emit: unknown span end is marked orphan, bad run ids are refused", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    assert.equal(node("_emit.mjs", ["span", "end", "r1", "s-nope"]).status, 0);
    assert.equal(events(dir)[0].orphan, true);
    assert.notEqual(node("_emit.mjs", ["../x", "a", "b", "c", "d"]).status, 0);
    assert.notEqual(node("_emit.mjs", ["span", "end", "r1", "s1", "--result", "maybe"]).status, 0);
  } finally {
    sb.restore();
  }
});

test("_inbox: write, list, reply round trip", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    assert.equal(node("_inbox.mjs", ["write", "r1", "--type", "steer", "--text", "use postgres"]).status, 0);
    const listed = JSON.parse(node("_inbox.mjs", ["list", "r1"]).stdout);
    const items = Array.isArray(listed) ? listed : listed.messages;
    assert.equal(items.length, 1);
    const file = items[0].file || items[0].filename;
    assert.equal(node("_inbox.mjs", ["reply", "r1", file, "--text", "ok"]).status, 0);
    assert.deepEqual(readdirSync(join(dir, "inbox")).filter((f) => f.endsWith(".json")), []);
    const types = events(dir).map((e) => e.type);
    assert.deepEqual(types, ["chat.msg", "chat.reply"]);
  } finally {
    sb.restore();
  }
});

test("_limits CLI: check detects a limit and record/status/clear round trip", () => {
  const sb = sandbox();
  try {
    seedRun(sb);
    const hit = JSON.parse(node("_limits.mjs", ["check", "--text", "You've hit your limit · resets 7pm (UTC)", "--at", "2026-12-11T15:00:00Z"]).stdout);
    assert.equal(hit.resets_at, "2026-12-11T19:00:00.000Z");
    const miss = JSON.parse(node("_limits.mjs", ["check", "--text", "Add rate limiting to the login endpoint"]).stdout);
    assert.equal(miss.limited, false);
    node("_limits.mjs", ["record", "r1", "--resets-at", "2099-01-01T00:00:00Z"]);
    assert.equal(JSON.parse(node("_limits.mjs", ["status", "r1"]).stdout).resets_at, "2099-01-01T00:00:00Z");
    node("_limits.mjs", ["clear", "r1"]);
    assert.deepEqual(JSON.parse(node("_limits.mjs", ["status", "r1"]).stdout), {});
  } finally {
    sb.restore();
  }
});

test("_hook: subagent spans pair, tool events need verbose, private fields never land", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    const base = { cwd: sb.ALBERT_PROJECTS_DIR, session_id: "x", agent_id: "ag1", agent_type: "loop-worker" };
    const secret = "SECRET PROMPT TEXT";
    node("_hook.mjs", [], JSON.stringify({ ...base, hook_event_name: "SubagentStart", prompt: secret }));
    node("_hook.mjs", [], JSON.stringify({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: secret }, duration_ms: 12 }));
    node("_hook.mjs", [], JSON.stringify({ ...base, hook_event_name: "SubagentStop", last_assistant_message: secret }));
    const ev = events(dir);
    assert.equal(ev.length, 2, "PostToolUse is skipped below verbose");
    assert.equal(ev[0].phase, "start");
    assert.equal(ev[1].phase, "end");
    assert.equal(ev[1].span_id, ev[0].span_id);
    assert.ok(ev[1].duration_ms >= 0);
    assert.ok(!readFileSync(join(dir, "events.jsonl"), "utf8").includes(secret));
    // garbage input never fails the hook
    assert.equal(node("_hook.mjs", [], "not json").status, 0);
  } finally {
    sb.restore();
  }
});

test("_hook: StopFailure rate_limit puts the run to sleep", () => {
  const sb = sandbox();
  try {
    const dir = seedRun(sb);
    node("_hook.mjs", [], JSON.stringify({ hook_event_name: "StopFailure", cwd: sb.ALBERT_PROJECTS_DIR, error_type: "rate_limit", error: "usage limit reached, resets in 2h" }));
    assert.equal(JSON.parse(readFileSync(join(dir, "progress.json"))).status, "sleeping");
    assert.ok(readdirSync(dir).includes("rate_limit.json"));
    assert.ok(readdirSync(sb.ALBERT_STORE_ROOT).includes("_rate_limit.json"));
  } finally {
    sb.restore();
  }
});

test("all runtime scripts pass node --check", () => {
  for (const f of readdirSync(fileURLToPath(RUNTIME)).filter((x) => x.endsWith(".mjs"))) {
    execFileSync(process.execPath, ["--check", bin(f)]);
  }
});
