// Pure-function tests: limits parsing, cron, workspace rules and goal rendering.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "./_helpers.mjs";

const L = await import("../harness/runtime/_limits.mjs");
const C = await import("../harness/runtime/_cron.mjs");
const W = await import("../harness/runtime/_workspace.mjs");

const at = (s) => new Date(s);

test("parseReset: clock times, rollover, zones, relative and epoch", () => {
  assert.equal(L.parseReset("resets 7pm (UTC)", at("2026-12-11T15:00:00Z")).toISOString(), "2026-12-11T19:00:00.000Z");
  assert.equal(L.parseReset("resets 2pm (UTC)", at("2026-12-11T15:00:00Z")).toISOString(), "2026-12-12T14:00:00.000Z");
  assert.equal(L.parseReset("resets 3:50pm (Asia/Tokyo)", at("2026-12-11T01:00:00Z")).toISOString(), "2026-12-11T06:50:00.000Z");
  assert.equal(L.parseReset("try again in 2h 15m", at("2026-12-11T15:00:00Z")).toISOString(), "2026-12-11T17:15:00.000Z");
  assert.equal(L.parseReset("Claude AI usage limit reached|1765465200", at("2026-12-11T00:00:00Z")).getTime(), 1765465200000);
  assert.equal(L.parseReset("resets 5", at("2026-12-11T15:00:00Z")), null);
});

test("detectLimit: specific phrases only, successful long output is never a limit", () => {
  assert.ok(L.detectLimit("You've hit your limit · resets 7pm"));
  assert.ok(L.detectLimit("Claude usage limit reached."));
  assert.equal(L.detectLimit("Implement rate limiting middleware for the API"), null);
  assert.equal(L.detectLimit("usage limit reached", { exitOk: true, outputBytes: 10000 }), null);
});

test("detectFromStreamEvent covers the stream-json shapes", () => {
  const r = L.detectFromStreamEvent({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1765465200, rateLimitType: "five_hour" } });
  assert.ok(r);
  assert.equal(r.resets_at, new Date(1765465200000).toISOString());
  assert.equal(L.detectFromStreamEvent({ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }), null);
  assert.equal(L.detectFromStreamEvent({ type: "assistant", message: { content: [{ type: "text", text: "rate limiting is done" }] } }), null);
});

test("wakeAt adds jitter after the reset and falls back when unknown", () => {
  const now = Date.parse("2026-12-11T15:00:00Z");
  // getTime, not Date.parse(date): going through a string drops the milliseconds
  for (let i = 0; i < 200; i++) {
    const w = L.wakeAt("2026-12-11T19:00:00Z", { now }).getTime();
    assert.ok(w >= Date.parse("2026-12-11T19:00:01Z") && w <= Date.parse("2026-12-11T19:01:30Z"), String(w));
  }
  const f = L.wakeAt(null, { now }).getTime();
  assert.ok(f >= now + 30 * 60000);
});

test("cron: next run, weekday ranges, CRON_TZ, refusal of names", () => {
  const fri = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(new Date(C.nextRun("*/15 * * * *", fri)).toISOString(), "2026-12-11T12:15:00.000Z");
  assert.equal(new Date(C.nextRun("30 7 * * 1-5", fri)).toISOString(), "2026-12-14T07:30:00.000Z");
  assert.equal(new Date(C.nextRun("CRON_TZ=America/New_York 0 9 * * *", fri)).toISOString(), "2026-12-11T14:00:00.000Z");
  assert.throws(() => C.parseCron("0 9 * * MON"));
  assert.equal(C.minIntervalMinutes("*/15 * * * *", fri), 15);
});

test("workspace: card rules, people cannot move into dispatcher columns, reopen needs a note", () => {
  const sb = sandbox();
  try {
    W.addCustomer("c1", {});
    W.addProject("c1", "p1", { path: "p1" });
    const card = W.addCard("c1", "p1", { title: "x", column: "ready" });
    assert.throws(() => W.moveCard("c1", "p1", card.id, "in_progress"), /only the dispatcher/);
    W.moveCard("c1", "p1", card.id, "done", { by: "dispatcher" });
    assert.throws(() => W.moveCard("c1", "p1", card.id, "ready"), /needs a note/);
    const reopened = W.moveCard("c1", "p1", card.id, "ready", { note: "the empty page still crashes" });
    assert.match(reopened.goal, /empty page still crashes/);
    assert.throws(() => W.addCard("c1", "p1", { title: "y", recurring: true, ends_when_met: true }));
    assert.throws(() => W.addCard("c1", "p1", { title: "z", role: "loop-worker" }));
    assert.throws(() => W.addProject("c1", "../evil", { path: "x" }));
  } finally {
    sb.restore();
  }
});

test("workspace: schedule floor and cap", () => {
  const sb = sandbox();
  try {
    W.addCustomer("c1", {});
    W.addProject("c1", "p1", { path: "p1" });
    assert.throws(() => W.addSchedule("c1", "p1", { cron: "*/15 * * * *", title: "too often" }), /60/);
    const s = W.addSchedule("c1", "p1", { cron: "0 3 * * *", title: "nightly" });
    assert.equal(s.enabled, true);
    assert.ok(Date.parse(s.next_run_at) > Date.now());
  } finally {
    sb.restore();
  }
});

test("goal.md: scheduled and event runs never merge or deploy unless relaxed", () => {
  const card = { id: "S-1@x", title: "t", goal: "g", policy: { merge_policy: "auto_on_signoff", allow_deploy: true }, initiator: "schedule" };
  const project = { id: "p1", customer: "c1" };
  const strict = W.renderGoalMd(card, { customer: { id: "c1" }, project, roles: W.DEFAULT_ROLES });
  assert.match(strict, /merge_policy: none/);
  assert.match(strict, /allow_deploy: false/);
  assert.match(strict, /initiator: schedule/);
  const relaxed = W.renderGoalMd(card, { customer: { id: "c1" }, project, roles: { ...W.DEFAULT_ROLES, relax_for_schedule: true } });
  assert.match(relaxed, /merge_policy: auto_on_signoff/);
  const human = W.renderGoalMd({ ...card, initiator: "human" }, { customer: { id: "c1" }, project, roles: W.DEFAULT_ROLES });
  assert.match(human, /allow_deploy: true/);
});

test("install-hooks adds idempotently and removes only its own entries", async () => {
  const H = await import("../tools/install-hooks.mjs");
  const mine = { type: "command", command: "echo mine" };
  let s = { model: "x", hooks: { PostToolUse: [{ matcher: "Bash", hooks: [mine] }] } };
  s = H.addHooks(s, "C:\\Users\\a\\.claude\\agent-runs\\_hook.mjs");
  s = H.addHooks(s, "/home/a/.claude/agent-runs/_hook.mjs");
  assert.equal(s.hooks.PostToolUse.length, 2);
  assert.equal(s.hooks.StopFailure[0].matcher, "rate_limit");
  assert.ok(s.hooks.SubagentStart[0].hooks[0].async);
  s = H.removeHooks(s);
  assert.deepEqual(s, { model: "x", hooks: { PostToolUse: [{ matcher: "Bash", hooks: [mine] }] } });
});

test("runner settings: allowlist merged, user entries kept, idempotent, never bypass", async () => {
  const { mergeRunnerSettings, RUNNER_ALLOW, RUNNER_DENY } = await import("../docker/runner-settings.mjs");
  const mine = { permissions: { allow: ["Bash(cargo:*)"], deny: ["Read(/secret)"], defaultMode: "bypassPermissions" }, hooks: { X: [] } };
  const once = mergeRunnerSettings(structuredClone(mine));
  const twice = mergeRunnerSettings(structuredClone(once));
  assert.deepEqual(once, twice);
  assert.equal(once.permissions.defaultMode, "acceptEdits");
  assert.ok(once.permissions.allow.includes("Bash(cargo:*)"));
  assert.ok(once.permissions.deny.includes("Read(/secret)"));
  for (const r of RUNNER_ALLOW) assert.ok(once.permissions.allow.includes(r));
  for (const r of RUNNER_DENY) assert.ok(once.permissions.deny.includes(r));
  assert.deepEqual(once.hooks, { X: [] });
});

test("workspace CLI --json keeps flag-shaped text verbatim", () => {
  const sb = sandbox();
  try {
    W.addCustomer("acme", {});
    W.addProject("acme", "p", { path: "p" });
    let printed;
    W.cli(["card", "add", "acme", "p", "--json", JSON.stringify({ title: "--goal x", goal: "--criteria y" })], (o) => (printed = o));
    assert.equal(printed.title, "--goal x");
    assert.equal(printed.goal, "--criteria y");
    assert.throws(() => W.cli(["card", "add", "acme", "p", "--json", "[1]"], () => {}), /object/);
  } finally {
    sb.restore();
  }
});

test("albert run: creates customer and project on first use, reuses them after", async () => {
  const sb = sandbox();
  try {
    const { mkdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "My Shop"), { recursive: true });
    const CLI = await import("../harness/runtime/_cli.mjs");
    const a = await CLI.quickRun("Add a health endpoint", { project: "My Shop" });
    assert.equal(a.customer, "local");
    assert.equal(a.project, "my-shop");
    assert.equal(a.card.column, "ready");
    const b = await CLI.quickRun("Write tests", { project: "My Shop" });
    assert.equal(b.project, "my-shop");
    assert.equal(W.loadWorkspace().projects.length, 1);
    await assert.rejects(CLI.quickRun("x", { project: "missing" }), /not found/);
  } finally {
    sb.restore();
  }
});
