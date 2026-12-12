// End to end: the real dispatcher process, launching a stub `claude` that behaves like a
// headless wake. Covers the whole loop across process boundaries: READY card -> launch ->
// stream capture -> run done -> card DONE; a due schedule; a webhook over real HTTP; a usage
// limit that puts the run to sleep and holds every other launch; and `once` waiting for its
// wakes. POSIX only: on Windows a script cannot be spawned without a shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandbox } from "./_helpers.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const DISPATCH = join(repo, "harness/runtime/_dispatch.mjs");
const EMIT = join(repo, "harness/runtime/_emit.mjs");
const W = await import("../harness/runtime/_workspace.mjs");
const posix = process.platform !== "win32";

// The stub reads ALBERT_STUB_MODE: "done" finishes the run, "limit" fails like a usage limit.
// The memory curator also calls it after a card is done (ALBERT_DRIVER=curator): it answers
// one proposal, so the whole path from DONE to a proposed memory entry runs here too.
function writeStub(dir) {
  const p = join(dir, "claude-stub");
  writeFileSync(p, `#!/usr/bin/env bash
if [ "$ALBERT_DRIVER" = "curator" ]; then
  echo '{"result":"{\\"entries\\":[{\\"kind\\":\\"command\\",\\"text\\":\\"Health checks live at GET /health.\\"}]}","is_error":false}'
  exit 0
fi
echo '{"type":"system","subtype":"init"}'
printf '%s\\n' "$@" > "$ALBERT_STORE_ROOT/args-$ALBERT_RUN_ID.txt"
mkdir -p "$ALBERT_STORE_ROOT/$ALBERT_RUN_ID"
if [ "$ALBERT_STUB_MODE" = "limit" ]; then
  echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"You have hit your limit. Your limit resets 11pm (UTC)"}'
  exit 1
fi
"${process.execPath}" "${EMIT}" span start "$ALBERT_RUN_ID" producer.run loop-worker T1 "T1 on sonnet" --span p.a.T1.sonnet >/dev/null
"${process.execPath}" "${EMIT}" span end "$ALBERT_RUN_ID" p.a.T1.sonnet --result ok >/dev/null
echo '{"status":"done","iteration":1}' > "$ALBERT_STORE_ROOT/$ALBERT_RUN_ID/progress.json"
echo '{"type":"result","subtype":"success","is_error":false}'
`);
  chmodSync(p, 0o755);
  return p;
}

function startDispatcher(sb, extraEnv = {}, cmd = "run") {
  const port = 42000 + Math.floor(Math.random() * 15000);
  const env = {
    ...process.env,
    ALBERT_STORE_ROOT: sb.ALBERT_STORE_ROOT,
    ALBERT_WORKSPACE_ROOT: sb.ALBERT_WORKSPACE_ROOT,
    ALBERT_PROJECTS_DIR: sb.ALBERT_PROJECTS_DIR,
    ALBERT_CLAUDE_BIN: writeStub(sb.base),
    ALBERT_TICK_SECONDS: "1",
    ALBERT_MIN_WAKE_GAP_SECONDS: "0",
    ALBERT_GITHUB_POLL_SECONDS: "0",
    ALBERT_HOOK_PORT: String(port),
    ALBERT_STUB_MODE: "done",
    ...extraEnv,
  };
  const proc = spawn(process.execPath, [DISPATCH, cmd], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  return { proc, port, env, log: () => log };
}

// Kill and wait: deleting the sandbox while the dispatcher still writes its state races.
async function stop(d) {
  if (!d || d.proc.exitCode !== null) return;
  const gone = new Promise((r) => d.proc.once("exit", r));
  d.proc.kill();
  await gone;
}

async function until(what, fn, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

function project(sb) {
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "shop", { path: "shop" });
  mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
}

test("dispatcher process: card, schedule and webhook each run to DONE", { skip: !posix }, async () => {
  const sb = sandbox();
  let d;
  try {
    project(sb);
    W.addCard("acme", "shop", { title: "Add a health endpoint", column: "ready" });
    d = startDispatcher(sb);

    const card = await until("C-1 done", () => {
      const c = W.getCard("acme", "shop", "C-1");
      return c && c.column === "done" ? c : null;
    });
    assert.equal(card.active_run_id, null);
    const runId = card.history.find((h) => h.to === "in_progress") ? readdirSync(sb.ALBERT_STORE_ROOT).find((n) => n.startsWith("shop-c-1")) : null;
    assert.ok(runId, "run folder exists");
    const args = readFileSync(join(sb.ALBERT_STORE_ROOT, `args-${runId}.txt`), "utf8").split("\n");
    assert.equal(args[0], "-p");
    assert.match(args[1], /^\/albert --card acme\/shop\/C-1 --run-id .* --driver dispatcher$/);
    assert.ok(args.includes("acceptEdits"));
    assert.ok(!args.includes("bypassPermissions"));
    assert.ok(existsSync(join(sb.ALBERT_STORE_ROOT, runId, "stream", "wake-0001.jsonl")));
    assert.match(readFileSync(join(sb.ALBERT_STORE_ROOT, runId, "goal.md"), "utf8"), /Add a health endpoint/);

    // The curator reads the finished card and proposes a memory entry for review.
    const proposed = await until("memory proposed", () => W.readMemory("acme", "shop").entries.find((e) => e.status === "proposed"));
    assert.equal(proposed.text, "Health checks live at GET /health.");
    assert.equal(proposed.card, "C-1");

    // A schedule that is due fires one card, which runs too.
    const sched = W.addSchedule("acme", "shop", { cron: "0 9 * * *", title: "Morning audit" });
    W.updateSchedules("acme", "shop", (cur) => {
      cur.schedules.find((s) => s.id === sched.id).next_run_at = new Date(Date.now() - 60000).toISOString();
      return cur;
    });
    const fired = await until("schedule card done", () => W.readBoard("acme", "shop").cards.find((c) => c.schedule_id === sched.id && c.column === "done"));
    assert.equal(fired.initiator, "schedule");
    assert.equal(fired.policy.merge_policy, "none");

    // A webhook over real HTTP: a bad secret is refused, the right one makes a card.
    const trig = W.addTrigger("acme", "shop", { kind: "webhook", title: "CI failed" });
    const url = `http://127.0.0.1:${d.port}/hook/acme/shop/${trig.id}`;
    const bad = await fetch(url, { method: "POST", headers: { "X-Albert-Secret": "nope" }, body: "{}" });
    assert.equal(bad.status, 403);
    const ok = await fetch(url, { method: "POST", headers: { "X-Albert-Secret": trig.secret, "Content-Type": "application/json" }, body: JSON.stringify({ build: 7 }) });
    assert.equal(ok.status, 202);
    const evCard = await until("webhook card done", () => W.readBoard("acme", "shop").cards.find((c) => c.initiator === "event" && c.column === "done"));
    assert.match(evCard.goal, /<event>[\s\S]*"build":7[\s\S]*<\/event>/);
  } finally {
    await stop(d);
    sb.restore();
  }
});

test("dispatcher process: a usage limit puts the run to sleep and holds new launches", { skip: !posix }, async () => {
  const sb = sandbox();
  let d;
  try {
    project(sb);
    W.addCard("acme", "shop", { title: "first", column: "ready", priority: 1 });
    W.addCard("acme", "shop", { title: "second", column: "ready", priority: 2 });
    W.setRoles("acme", "shop", { wip: { in_progress: 2 } });
    d = startDispatcher(sb, { ALBERT_STUB_MODE: "limit" });
    const card = await until("C-1 sleeping", () => {
      const c = W.getCard("acme", "shop", "C-1");
      return c && c.sleeping_until ? c : null;
    });
    assert.equal(card.column, "in_progress");
    const progress = JSON.parse(readFileSync(join(sb.ALBERT_STORE_ROOT, card.active_run_id, "progress.json"), "utf8"));
    assert.equal(progress.status, "sleeping");
    assert.ok(existsSync(join(sb.ALBERT_STORE_ROOT, "_rate_limit.json")));
    // Several more ticks: the second card must stay READY while the window is closed.
    await new Promise((r) => setTimeout(r, 3500));
    assert.equal(W.getCard("acme", "shop", "C-2").column, "ready");
    assert.equal(W.getCard("acme", "shop", "C-2").active_run_id, null);
    const state = JSON.parse(readFileSync(join(sb.ALBERT_STORE_ROOT, "_dispatcher.json"), "utf8"));
    assert.equal(state.runs[card.active_run_id].crashes, 0, "a limit is not a crash");
  } finally {
    await stop(d);
    sb.restore();
  }
});

test("dispatcher once: waits for the wake it launched, then shows it on the board", { skip: !posix }, () => {
  const sb = sandbox();
  try {
    project(sb);
    W.addCard("acme", "shop", { title: "one shot", column: "ready" });
    W.addCard("acme", "shop", { title: "next one", column: "ready" });
    const r = spawnSync(process.execPath, [DISPATCH, "once"], { env: startEnv(sb), encoding: "utf8", timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(W.getCard("acme", "shop", "C-1").column, "done");
    // The mirror-only second pass launched nothing new.
    assert.equal(W.getCard("acme", "shop", "C-2").column, "ready");
  } finally {
    sb.restore();
  }
});

function startEnv(sb) {
  return {
    ...process.env,
    ALBERT_STORE_ROOT: sb.ALBERT_STORE_ROOT,
    ALBERT_WORKSPACE_ROOT: sb.ALBERT_WORKSPACE_ROOT,
    ALBERT_PROJECTS_DIR: sb.ALBERT_PROJECTS_DIR,
    ALBERT_CLAUDE_BIN: writeStub(sb.base),
    ALBERT_MIN_WAKE_GAP_SECONDS: "0",
    ALBERT_GITHUB_POLL_SECONDS: "0",
    ALBERT_HOOK_PORT: "0",
    ALBERT_STUB_MODE: "done",
  };
}
