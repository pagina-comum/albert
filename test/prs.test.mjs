// Pull requests by email: the watcher records a run's pull requests on its card, the notices
// are replyable, and a reply's first line (APPROVE, CLOSE, FIX, feedback) is carried out by
// the runner only when the sender, the sender's authentication and the reference check out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const P = await import(new URL("_prs.mjs", RUNTIME).href);
const N = await import(new URL("_notify.mjs", RUNTIME).href);
const I = await import(new URL("_instruct.mjs", RUNTIME).href);

const REPO = "acme/store";
const cfg = { api: "https://gh.test", token: "t", pollSeconds: 60, mergeMethod: "squash" };

// A tiny GitHub: one pull request from a run branch, check runs, merge, close, comments.
function fakeGithub(state) {
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, opts = {}) => {
    const path = url.replace(cfg.api, "");
    const method = opts.method || "GET";
    calls.push(`${method} ${path}`);
    if (method === "GET" && path.startsWith(`/repos/${REPO}/pulls?`)) return json(state.pulls);
    if (method === "GET" && /\/pulls\/\d+$/.test(path)) return json(state.pulls.find((p) => path.endsWith(`/${p.number}`)));
    if (path.includes("/check-runs")) return json({ check_runs: state.checks });
    if (method === "PUT" && path.endsWith("/merge")) { state.pulls[0].merged_at = "2026-12-12T12:00:00Z"; return json({ merged: true }); }
    if (method === "PATCH") { state.pulls[0].state = "closed"; return json({}); }
    if (method === "POST" && path.endsWith("/comments")) return json({ id: 1 }, 201);
    return json({ message: "not found" }, 404);
  };
  return { fetchImpl, calls };
}

function setup(sb) {
  mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "store", { path: "shop", baseBranch: "development" });
  W.setIntegration("acme", "store", "github", { enabled: true, repository: REPO });
  const card = W.addCard("acme", "store", { title: "Cart API", goal: "Add POST /cart" });
  W.updateBoard("acme", "store", (b) => {
    Object.assign(b.cards.find((c) => c.id === card.id), { run_ids: ["store-c-1-2026-12-12-100000"], column: "done" });
    return b;
  });
  const state = {
    pulls: [
      { number: 42, title: "Cart API", html_url: `https://github.com/${REPO}/pull/42`, state: "open", draft: false, merged_at: null, mergeable: true, updated_at: "2026-12-12T11:00:00Z", head: { ref: "harness/store-c-1-2026-12-12-100000-chunk-a", sha: "abc" }, base: { ref: "development" } },
      { number: 7, title: "Someone else", html_url: "x", state: "open", head: { ref: "feature/x", sha: "def" }, base: { ref: "development" } },
    ],
    checks: [{ name: "build", status: "completed", conclusion: "failure" }, { name: "lint", status: "completed", conclusion: "success" }],
  };
  return { card, state };
}

test("branches map to cards; checks summarize; commands parse", () => {
  const cards = [{ id: "A", run_ids: ["r-1"] }, { id: "B", run_ids: ["r-10"] }];
  assert.equal(P.cardForBranch(cards, "harness/r-10-chunk-a").card.id, "B");
  assert.equal(P.cardForBranch(cards, "harness/r-1").card.id, "A");
  assert.equal(P.cardForBranch(cards, "feature/r-1"), null);
  assert.deepEqual(P.summarizeChecks([{ name: "a", status: "completed", conclusion: "success" }, { name: "b", status: "in_progress" }]), { checks: "pending", failed: [] });
  assert.equal(P.summarizeChecks([]).checks, "none");
  assert.equal(P.parseCommand("Approve\n\nthanks").command, "merge");
  assert.equal(P.parseCommand("LGTM").command, "merge");
  assert.equal(P.parseCommand("close").command, "close");
  assert.deepEqual(P.parseCommand("fix: also bump the timeout"), { command: "fix", text: "also bump the timeout" });
  assert.deepEqual(P.parseCommand("Please rename the endpoint to /basket"), { command: "feedback", text: "Please rename the endpoint to /basket" });
  assert.equal(P.parseCommand("approve this only if the tests pass").command, "feedback", "a sentence is feedback, not a command");
});

test("the watcher records the run's pull request; the notices are replyable and carry the PR", async () => {
  const sb = sandbox();
  try {
    const { card, state } = setup(sb);
    const gh = fakeGithub(state);
    assert.equal(await P.watchProject({ customer: "acme", id: "store" }, REPO, { config: cfg, fetchImpl: gh.fetchImpl }), 1);
    const c = W.getCard("acme", "store", card.id);
    assert.equal(c.prs.length, 1);
    assert.deepEqual([c.prs[0].number, c.prs[0].checks, c.prs[0].failed_checks], [42, "failure", ["build"]]);
    const evs = N.detect({ now: Date.parse("2026-12-12T12:00:00Z"), config: N.mailConfigFromEnv({}) });
    const opened = evs.find((e) => e.kind === "pr_opened");
    const failed = evs.find((e) => e.kind === "ci_failed");
    assert.equal(opened.ref.pr, 42);
    assert.match(failed.text, /build/);
    assert.match(opened.text, /APPROVE/);
  } finally { sb.restore(); }
});

test("email replies: APPROVE needs authentication and green checks, FIX reopens the card on the same branch", async () => {
  const sb = sandbox();
  try {
    const { card, state } = setup(sb);
    const gh = fakeGithub(state);
    await P.watchProject({ customer: "acme", id: "store" }, REPO, { config: cfg, fetchImpl: gh.fetchImpl });
    N.setSettings({ email: { to: "me@example.com" }, inbound: { enabled: true } });
    const config = { ...N.mailConfigFromEnv({}), inbox: null };
    const key = "k".repeat(32);
    const subject = `Re: [Amalia] Pull request #42 to review ${N.subjectRef("acme", "store", `${card.id}@pr42`, key)}`;
    const mail = (text, auth, id) => ({ from: "me@example.com", subject, text, message_id: id, auth_results: auth, recipients: [] });
    // not authenticated: refused before anything is queued
    const refused = N.ingest(mail("APPROVE", "", "<m1>"), { config, key });
    assert.equal(refused.status, "rejected");
    // authenticated, but the build check failed: queued, then refused by the runner
    const q = N.ingest(mail("APPROVE", "mx.google.com; dkim=pass; spf=pass", "<m2>"), { config, key });
    assert.deepEqual([q.action, q.pr_command, q.status, q.target.pr], ["pr", "merge", "queued", 42]);
    await P.processCommands({ config: cfg, fetchImpl: gh.fetchImpl });
    const after = I.readInstructions().find((x) => x.id === q.id);
    assert.equal(after.status, "failed");
    assert.match(after.result, /checks failed.*build/);
    // FIX: the card is done, so it reopens in READY and the next run updates #42's branch
    N.ingest(mail("FIX", "", "<m3>"), { config, key });
    await P.processCommands({ config: cfg, fetchImpl: gh.fetchImpl });
    const c = W.getCard("acme", "store", card.id);
    assert.equal(c.column, "ready");
    assert.equal(c.update_pr.branch, "harness/store-c-1-2026-12-12-100000-chunk-a");
    assert.ok(gh.calls.some((x) => x.startsWith("POST") && x.endsWith("/issues/42/comments")), "the feedback is on the pull request too");
    const md = W.renderGoalMd(c, { customer: W.getCustomer("acme"), project: W.getProject("acme", "store"), roles: W.readRoles("acme", "store"), goals: W.effectiveGoals("acme", "store") });
    assert.match(md, /## Pull request to update\npr_number: 42\npr_branch: harness\/store-c-1/);
    // checks go green: APPROVE merges it
    state.checks = [{ name: "build", status: "completed", conclusion: "success" }];
    const ok = N.ingest(mail("approve", "dkim=pass", "<m4>"), { config, key });
    await P.processCommands({ config: cfg, fetchImpl: gh.fetchImpl });
    assert.equal(I.readInstructions().find((x) => x.id === ok.id).status, "applied");
    assert.ok(gh.calls.includes(`PUT /repos/${REPO}/pulls/42/merge`));
    const merged = W.getCard("acme", "store", card.id);
    assert.equal(merged.prs[0].state, "merged");
    assert.equal(merged.update_pr, null, "a merged pull request is no longer one to update");
    // a forged reference is refused
    const bad = N.ingest({ ...mail("APPROVE", "dkim=pass", "<m5>"), subject: subject.replace(/k=[0-9a-f]+/, "k=000000000000") }, { config, key });
    assert.equal(bad.status, "rejected");
  } finally { sb.restore(); }
});

test("delegating by email: a project tag with a word picks the action; direct mode needs authentication", () => {
  const sb = sandbox();
  try {
    setup(sb);
    const config = { ...N.mailConfigFromEnv({}), inbox: null };
    N.setSettings({ email: { to: "me@example.com" }, inbound: { enabled: true } });
    const mail = (subject, auth, id) => ({ from: "me@example.com", subject, text: "Add a sitemap with every product page.", message_id: id, auth_results: auth, recipients: [] });
    const waiting = N.ingest(mail("[amalia acme/store ready] Sitemap", "dkim=pass", "<a1>"), { config, key: "x" });
    assert.deepEqual([waiting.status, waiting.action], ["pending", "ready"], "approve mode: waits on Home");
    N.setSettings({ inbound: { new_mail: "direct" } });
    const direct = N.ingest(mail("[amalia acme/store ready] Sitemap", "dkim=pass", "<a2>"), { config, key: "x" });
    assert.equal(direct.status, "applied");
    assert.match(direct.result, /READY/);
    const po = N.ingest(mail("[amalia acme/store po] Saved carts", "spf=pass", "<a3>"), { config, key: "x" });
    assert.deepEqual([po.status, po.action], ["applied", "po"]);
    const unauth = N.ingest(mail("[amalia acme/store] Sitemap", "", "<a4>"), { config, key: "x" });
    assert.equal(unauth.status, "pending", "without authentication it still waits for you");
    assert.throws(() => N.setSettings({ inbound: { new_mail: "always" } }), /approve or direct/);
  } finally { sb.restore(); }
});
