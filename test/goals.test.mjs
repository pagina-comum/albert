// Goals, rules and delivery: stored per customer and project, combined for a run, written into
// goal.md, enforced by the dispatcher's git guard, and the agent email events that go with them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const G = await import(new URL("_guard.mjs", RUNTIME).href);
const N = await import(new URL("_notify.mjs", RUNTIME).href);

function setup(sb) {
  mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "store", { path: "shop" });
}

test("goals are validated: unknown fields, bad branches, merge modes, limits", () => {
  assert.throws(() => W.validateGoals({ wishes: [] }), /unknown goals field/);
  assert.throws(() => W.validateGoals({ delivery: { base_branch: "dev; rm -rf /" } }), /plain branch name/);
  assert.throws(() => W.validateGoals({ delivery: { base_branch: "--force" } }), /plain branch name/);
  assert.throws(() => W.validateGoals({ delivery: { merge: "yolo" } }), /merge must be one of/);
  assert.throws(() => W.validateGoals({ delivery: { color: "red" } }), /unknown delivery field/);
  assert.throws(() => W.validateGoals({ goals: Array.from({ length: 13 }, (_, i) => `g${i}`) }), /at most 12 goals/);
  const ok = W.validateGoals({ goals: "Ship checkout\n\n  Faster pages  ", rules: [{ text: "No secrets", check: "true" }], delivery: { protected_branches: "main, release" } });
  assert.deepEqual(ok.goals, [{ text: "Ship checkout" }, { text: "Faster pages" }]);
  assert.deepEqual(ok.rules, [{ text: "No secrets", check: true }]);
  assert.deepEqual(ok.delivery.protected_branches, ["main", "release"]);
});

test("customer and project combine: goals and rules add up, delivery overrides, base branch is protected", () => {
  const sb = sandbox();
  try {
    setup(sb);
    W.setGoals("acme", null, { goals: ["Accessible pages"], rules: ["Conventional commits"], delivery: { base_branch: "development", merge: "human", protected_branches: ["main"] } });
    W.setGoals("acme", "store", { goals: [{ text: "One-page checkout", target: "March" }], rules: [{ text: "Contract test per API change", check: true }], delivery: { protected_branches: ["release"] } });
    const g = W.effectiveGoals("acme", "store");
    assert.deepEqual(g.goals.map((x) => x.scope), ["customer", "project"]);
    assert.equal(g.rules.length, 2);
    assert.equal(g.delivery.base_branch, "development", "the customer's base branch when the project has none");
    assert.equal(g.delivery.merge, "human");
    assert.deepEqual(g.delivery.protected_branches, ["development", "main", "release"]);
    W.updateProject("acme", "store", { base_branch: "develop" });
    assert.equal(W.effectiveGoals("acme", "store").delivery.base_branch, "develop", "the project's own base branch wins");
    W.setGoals("acme", "store", { delivery: { require_pr: false } });
    assert.deepEqual(W.effectiveGoals("acme", "store").delivery.protected_branches, ["main"], "without require_pr the base branch is not protected");
  } finally { sb.restore(); }
});

test("goal.md carries goals, rules, the delivery policy, and checked rules as gates", () => {
  const sb = sandbox();
  try {
    setup(sb);
    W.setGoals("acme", null, { rules: ["Conventional commits", { text: "No new deps, ever", check: true }], delivery: { base_branch: "development", merge: "human" } });
    W.setGoals("acme", "store", { goals: [{ text: "One-page checkout", target: "March" }] });
    const card = W.addCard("acme", "store", { title: "Cart API", goal: "Add POST /cart", merge_policy: "auto_on_signoff", base_branch: "feature-x" });
    const md = W.renderGoalMd(card, { customer: W.getCustomer("acme"), project: W.getProject("acme", "store"), roles: W.readRoles("acme", "store"), goals: W.effectiveGoals("acme", "store") });
    assert.match(md, /merge_policy: none/, "people merge overrides the card");
    assert.match(md, /base_branch: development/, "pull requests always target the base branch");
    assert.match(md, /require_pr: true/);
    assert.match(md, /protected_branches: development/);
    assert.match(md, /## Goals\n[^#]*- One-page checkout \(target: March\)/);
    assert.match(md, /## Rules\n[^#]*All code reaches development through a pull request/);
    assert.match(md, /extra_gates: No new deps; ever/, "a checked rule is a gate, with its comma made safe");
    assert.ok(W.projectBrief("acme", "store").goals.goals.length === 1, "the product owner sees the goals");
    const auto = W.cardPolicy({ policy: { merge_policy: "none" }, initiator: "human" }, { goals: { delivery: { merge: "auto_on_signoff" } } });
    assert.equal(auto.merge_policy, "auto_on_signoff");
    const sched = W.cardPolicy({ policy: { merge_policy: "none" }, initiator: "schedule" }, { goals: { delivery: { merge: "auto_on_signoff" } } });
    assert.equal(sched.merge_policy, "none", "a scheduled run still never merges unless the project relaxes it");
  } finally { sb.restore(); }
});

test("the guard: disallowed commands, and a pre-push hook that refuses protected branches", () => {
  const g = G.guardFor({ delivery: { require_pr: true, protected_branches: ["development", "main"], merge: "human" } }, { merge_policy: "none" });
  assert.deepEqual(g.protected, ["development", "main"]);
  assert.equal(g.denyMerge, true);
  assert.ok(G.disallowedTools(g).includes("Bash(gh pr merge:*)"));
  assert.ok(G.disallowedTools(g).includes("Bash(git push origin development:*)"));
  assert.equal(G.isActive(G.guardFor({ delivery: { require_pr: false, protected_branches: ["main"] } }, {})), false);
  const sb = sandbox();
  try {
    const repo = join(sb.base, "repo");
    const remote = join(sb.base, "remote.git");
    const git = (args, env = {}) => execFileSync("git", args, { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" });
    execFileSync("git", ["init", "-q", "--bare", remote]);
    mkdirSync(repo);
    git(["init", "-q", "-b", "development"]);
    git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"]);
    git(["remote", "add", "origin", remote]);
    // the project's own pre-push hook must still run
    mkdirSync(join(repo, ".githooks"));
    writeFileSync(join(repo, ".githooks", "pre-push"), "#!/bin/sh\ntouch \"$(git rev-parse --show-toplevel)/.own-hook-ran\"\nexit 0\n", { mode: 0o755 });
    git(["config", "core.hooksPath", ".githooks"]);
    const guard = G.prepareGuard(join(sb.base, "run"), repo, g, {});
    assert.ok(existsSync(join(guard.hooks, "pre-push")));
    assert.throws(() => git(["push", "origin", "development"], guard.env), /Amalia guard/);
    git(["checkout", "-q", "-b", "harness/run-1"]);
    git(["push", "-q", "origin", "harness/run-1"], guard.env);
    assert.ok(existsSync(join(repo, ".own-hook-ran")), "the project's own hook ran for the allowed push");
    assert.throws(() => git(["push", "origin", "HEAD:main"], guard.env), /protected branch/);
  } finally { sb.restore(); }
});

test("email: pull request opened and agent failures from run events, with project and agent scope", () => {
  const sb = sandbox();
  try {
    setup(sb);
    const card = W.addCard("acme", "store", { title: "Cart API", goal: "Add POST /cart" });
    W.updateBoard("acme", "store", (b) => {
      b.cards.find((c) => c.id === card.id).run_ids = ["run-x"];
      return b;
    });
    const dir = join(sb.ALBERT_STORE_ROOT, "run-x");
    mkdirSync(dir, { recursive: true });
    const now = Date.parse("2026-12-12T12:00:00Z");
    const ts = (m) => new Date(now - m * 60000).toISOString();
    writeFileSync(join(dir, "events.jsonl"), [
      { ts: ts(30), type: "pr.opened", actor: "controller", target: "development", summary: "PR #42 opened: cart API" },
      { ts: ts(20), type: "gate.result", actor: "code-reviewer", target: "controller", summary: "T1 review FAIL: missing contract test", task_id: "T1" },
      { ts: ts(10), type: "task.end", actor: "loop-worker", span_id: "s1", phase: "end", span_status: "fail" },
      { ts: ts(5), type: "gate.result", actor: "loop-qa", target: "controller", summary: "T1 qa PASS" },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const evs = N.detect({ now, config: N.mailConfigFromEnv({}) });
    const pr = evs.find((e) => e.kind === "pr_opened");
    assert.ok(pr && /PR #42/.test(pr.text));
    assert.equal(pr.ref.agent, "albert", "the controller is the orchestrator");
    const fails = evs.filter((e) => e.kind === "agent_fail");
    assert.deepEqual(fails.map((e) => e.ref.agent).sort(), ["code-reviewer", "loop-worker"]);
    const settings = N.setSettings({ email: { enabled: true, events: { agent_fail: true }, agents: "code-reviewer", projects: ["acme/store"] } });
    assert.equal(N.emailWanted(settings, "agent_fail", fails.find((e) => e.ref.agent === "code-reviewer").ref), true);
    assert.equal(N.emailWanted(settings, "agent_fail", fails.find((e) => e.ref.agent === "loop-worker").ref), false, "other agents stay on Home only");
    assert.equal(N.emailWanted(settings, "card_done", { customer: "acme", project: "store" }), true, "the agent filter does not touch card events");
    assert.equal(N.emailWanted(settings, "card_done", { customer: "globex", project: "site" }), false, "projects outside the list are not emailed");
    assert.throws(() => N.setSettings({ email: { projects: ["acme/nope"] } }), /no such project/);
  } finally { sb.restore(); }
});
