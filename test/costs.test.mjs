// Cost accounting: tier split, blended pricing, ownership, weekly windows, and the spend
// controls (pause, budgets) the dispatcher honours before starting a card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "./_helpers.mjs";

const W = await import("../harness/runtime/_workspace.mjs");
const C = await import("../harness/runtime/_costs.mjs");
const D = await import("../harness/runtime/_dispatch.mjs");

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86400000;

function run(sb, id, { tokens, tasks = [], owner = null, days = [0], byTier = null }) {
  const dir = join(sb.ALBERT_STORE_ROOT, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "progress.json"), JSON.stringify({ run_id: id, status: "running", tokens_spent: tokens, ...(byTier ? { tokens_by_tier: byTier } : {}) }));
  writeFileSync(join(dir, "tasks.json"), JSON.stringify({ tasks }));
  if (owner) writeFileSync(join(dir, "card.json"), JSON.stringify({ customer: owner[0], project: owner[1], card: { id: "C-1" } }));
  writeFileSync(join(dir, "events.jsonl"), days.map((d) => JSON.stringify({ ts: new Date(NOW - d * DAY).toISOString(), type: "x" })).join("\n") + "\n");
}

async function withWs(fn) {
  const sb = sandbox();
  try {
    W.addCustomer("acme", { name: "Acme", timezone: "UTC" });
    W.addProject("acme", "shop", { path: "shop" });
    W.addProject("acme", "blog", { path: "blog" });
    return await fn(sb);
  } finally {
    sb.restore();
  }
}

test("blended rate and tier split", () => {
  const p = C.DEFAULT_PRICING;
  // opus: 0.2*4 + 0.1*5 + 0.55*0.2 + 0.15*20 = 0.8 + 0.5 + 0.11 + 3 = 4.41
  assert.equal(Math.round(C.blendedRate(p, "opus") * 100) / 100, 4.41);
  assert.ok(C.blendedRate(p, "haiku") < C.blendedRate(p, "sonnet"));
  assert.deepEqual(C.tierSplit({ tokens_spent: 900 }, [{ model: "haiku" }, { model: "opus" }, { model: "opus" }]), { haiku: 300, opus: 600 });
  assert.deepEqual(C.tierSplit({ tokens_spent: 500 }, []), { sonnet: 500 });
  assert.deepEqual(C.tierSplit({ tokens_spent: 500, tokens_by_tier: { opus: 400, haiku: 100 } }, []), { opus: 400, haiku: 100 });
});

test("report attributes runs to customers and projects across days", () => withWs((sb) => {
  run(sb, "run-a", { tokens: 2_000_000, tasks: [{ model: "opus" }], owner: ["acme", "shop"], days: [0, 1] });
  run(sb, "run-b", { tokens: 1_000_000, tasks: [{ model: "haiku" }], owner: ["acme", "blog"], days: [10] });
  run(sb, "run-c", { tokens: 500_000, days: [0] }); // no owner
  const r = C.costReport({ days: 30, now: NOW });
  const acme = r.customers.find((c) => c.id === "acme");
  const shop = acme.projects.find((p) => p.id === "shop");
  const blog = acme.projects.find((p) => p.id === "blog");
  assert.equal(shop.week.tokens, 2_000_000);
  assert.equal(shop.week.cost, Math.round(2 * C.blendedRate(C.DEFAULT_PRICING, "opus") * 100) / 100);
  assert.equal(blog.week.tokens, 0, "ten days ago is outside the week");
  assert.equal(blog.month.tokens, 1_000_000);
  assert.equal(acme.today.tokens, 1_000_000, "half of run-a's events are today");
  assert.equal(r.totals.unassigned_week.tokens, 500_000);
  assert.equal(r.daily.length, 30);
  assert.equal(r.daily[29].day, "2026-12-11");
  assert.ok(r.daily[29].by_customer.acme > 0 && r.daily[29].by_customer.unassigned > 0);
  assert.equal(r.tiers.opus.tokens, 2_000_000);
  assert.equal(r.top_runs[0].run_id, "run-a");
}));

test("pricing.json overrides defaults per field", () => withWs(() => {
  writeFileSync(join(W.root(), "pricing.json"), JSON.stringify({ tiers: { opus: { output: 40 } }, blend: { output: 1, input: 0, cache_read: 0, cache_write: 0 } }));
  const p = C.readPricing();
  assert.equal(p.tiers.opus.input, 4);
  assert.equal(C.blendedRate(p, "opus"), 40);
}));

test("spend controls: pause and weekly budgets block launches with a reason", () => withWs((sb) => {
  run(sb, "run-a", { tokens: 2_000_000, tasks: [{ model: "opus" }], owner: ["acme", "shop"], days: [0] });
  const runs = C.runCosts();
  assert.equal(C.spendBlock("acme", "shop", { now: NOW, runs }), null);
  W.setSpendControls("acme", "shop", { week_token_budget: 1_000_000 });
  assert.match(C.spendBlock("acme", "shop", { now: NOW, runs }), /project weekly token budget reached/);
  assert.equal(C.spendBlock("acme", "blog", { now: NOW, runs }), null, "the other project is unaffected");
  W.setSpendControls("acme", "shop", { week_token_budget: "" });
  W.setSpendControls("acme", null, { week_cost_budget: 5 });
  assert.match(C.spendBlock("acme", "blog", { now: NOW, runs }), /customer weekly cost budget reached \(\$8\.82 of \$5\)/);
  W.setSpendControls("acme", null, { week_cost_budget: null, paused: true, paused_reason: "invoice review" });
  assert.equal(C.spendBlock("acme", "blog", { now: NOW, runs }), "customer paused: invoice review");
  W.setSpendControls("acme", null, { paused: false });
  W.setSpendControls("acme", "blog", { paused: true });
  assert.equal(C.spendBlock("acme", "blog", { now: NOW, runs }), "project paused");
  assert.throws(() => W.setSpendControls("acme", null, { week_cost_budget: -1 }), /positive number/);
  assert.throws(() => W.setSpendControls("acme", null, { tokens: 1 }), /unknown spend control/);
}));

test("the dispatcher leaves a paused project's ready card waiting with the reason", () => withWs(async (sb) => {
  mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
  W.addCard("acme", "shop", { title: "Do it", column: "ready" });
  W.setSpendControls("acme", "shop", { paused: true, paused_reason: "over budget this month" });
  const spawned = [];
  const d = D.createDispatcher({
    config: { ...D.configFromEnv({}), hookPort: 0, githubPollSeconds: 0, minWakeGapSeconds: 0 },
    spawnRun: (ctx) => { spawned.push(ctx); return { kill() {}, onExit() {} }; },
    log: () => {},
  });
  await d.tick();
  assert.equal(spawned.length, 0);
  const card = W.getCard("acme", "shop", "C-1");
  assert.equal(card.column, "ready");
  assert.equal(card.ask, "project paused: over budget this month");
}));
