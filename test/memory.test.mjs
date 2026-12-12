// Project memory: the secret scan, entries and their review states, the block each run receives,
// the dispatcher handing it to a run, and the curator proposing entries after a finished card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const X = await import(new URL("_secrets.mjs", RUNTIME).href);
const D = await import(new URL("_dispatch.mjs", RUNTIME).href);
const S = await import(new URL("_store.mjs", RUNTIME).href);
const C = await import(new URL("_curator.mjs", RUNTIME).href);

function setup(sb) {
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "store", { path: "shop" });
  mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
}

// Built at run time so this file holds no string a secret scanner would flag.
const fake = {
  github: "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8",
  anthropic: "sk-ant-" + "api03-" + "x".repeat(10) + "Y7z8W9v0U1t2S3r4Q5p6",
  aws: "AKIA" + "IOSFODNN7EXAMPLQ",
};

test("secret scan: finds tokens and keys, never returns their value, ignores placeholders", () => {
  const text = `line one\ntoken ${fake.github} here\nexport API_KEY=${"k9F" + "2mQ7xL4pR8vT1zW6"}\nAPI_KEY=<your key here>\npassword=changeme`;
  const found = X.scanText(text);
  assert.ok(found.some((f) => f.kind === "github-token" || /github/.test(f.kind)), JSON.stringify(found));
  assert.ok(found.some((f) => f.line === 3), "assignment with a random-looking value");
  assert.ok(!found.some((f) => f.line === 4), "placeholder is not a secret");
  assert.ok(found.every((f) => !("value" in f) && !JSON.stringify(f).includes(fake.github)));
  assert.ok(X.hasSecret(`key ${fake.anthropic}`));
  assert.ok(X.hasSecret(fake.aws));
  assert.equal(X.hasSecret("Run npm test -- --runInBand before pushing"), false);
  const red = X.redact(`a ${fake.github} b`);
  assert.ok(!red.includes(fake.github) && red.startsWith("a ") && red.endsWith(" b"));
  assert.match(X.describe(found), /line 2/);
});

test("memory entries: people's are active, the curator's wait, duplicates and secrets are refused", () => {
  const sb = sandbox();
  try {
    setup(sb);
    const a = W.addMemory("acme", "store", { kind: "command", text: "Run npm test -- --runInBand", pinned: true });
    assert.equal(a.id, "M-1");
    assert.equal(a.status, "active");
    assert.equal(a.source, "you");
    const p = W.addMemory("acme", "store", { kind: "pitfall", text: "Stock is reserved on add to cart and released after 30 minutes." }, { by: "curator", run: "run-1", card: "C-3" });
    assert.equal(p.status, "proposed");
    assert.equal(p.source, "run:run-1");
    assert.equal(p.card, "C-3");
    const dup = W.addMemory("acme", "store", { kind: "command", text: "  run NPM test -- --runInBand  " });
    assert.equal(dup.duplicate, true);
    assert.equal(W.readMemory("acme", "store").entries.length, 2);
    assert.throws(() => W.addMemory("acme", "store", { kind: "command", text: `use ${fake.github} to push` }), /memory never stores credentials/);
    assert.throws(() => W.addMemory("acme", "store", { kind: "opinion", text: "x" }), /kind/);
    // auto-accept a kind: the curator's entries of that kind go straight in
    W.setMemorySettings("acme", "store", { auto_accept: ["architecture"], budget_tokens: 500 });
    assert.throws(() => W.setMemorySettings("acme", "store", { budget_tokens: 50 }), /between 200 and 20000/);
    const arch = W.addMemory("acme", "store", { kind: "architecture", text: "Cart lives in src/cart; prices come from the catalogue API." }, { by: "curator", run: "run-2" });
    assert.equal(arch.status, "active");
  } finally {
    sb.restore();
  }
});

test("review: keep with an edit, drop, retire, restore, forget", () => {
  const sb = sandbox();
  try {
    setup(sb);
    const p1 = W.addMemory("acme", "store", { kind: "decision", text: "Use Postgres." }, { by: "curator" });
    const p2 = W.addMemory("acme", "store", { kind: "glossary", text: "SKU: stock keeping unit." }, { by: "curator" });
    const kept = W.decideMemory("acme", "store", p1.id, "keep", { text: "Use Postgres 16 for orders." });
    assert.equal(kept.status, "active");
    assert.equal(kept.text, "Use Postgres 16 for orders.");
    assert.equal(kept.decided, "keep");
    assert.throws(() => W.decideMemory("acme", "store", p1.id, "drop"), /not proposed/);
    assert.equal(W.decideMemory("acme", "store", p2.id, "drop").status, "retired");
    assert.equal(W.updateMemory("acme", "store", p1.id, { status: "retired" }).status, "retired");
    assert.equal(W.updateMemory("acme", "store", p1.id, { status: "active" }).status, "active");
    W.forgetMemory("acme", "store", p2.id);
    assert.deepEqual(W.readMemory("acme", "store").entries.map((e) => e.id), [p1.id]);
    assert.throws(() => W.forgetMemory("acme", "store", "M-99"), /no memory entry/);
  } finally {
    sb.restore();
  }
});

test("memory block: customer and project, active only, pinned first, within the budget, stable hash", () => {
  const sb = sandbox();
  try {
    setup(sb);
    W.addMemory("acme", null, { kind: "convention", text: "Conventional commits on every project." });
    W.addMemory("acme", "store", { kind: "command", text: "Unit tests: npm test." });
    W.addMemory("acme", "store", { kind: "pitfall", text: "Never mock the payment client; use the sandbox." , pinned: true });
    W.addMemory("acme", "store", { kind: "decision", text: "Proposed only." }, { by: "curator" });
    for (let i = 0; i < 40; i++) W.addMemory("acme", "store", { kind: "glossary", text: `Term ${i}: ${"a long explanation of the word ".repeat(4)}` });
    const b = W.memoryBlock("acme", "store", { budgetTokens: 200 });
    assert.ok(b.tokens <= 200, `tokens ${b.tokens}`);
    assert.ok(b.left_out > 0);
    assert.match(b.lines[0], /^- \[pitfall\] Never mock/);
    const all = W.memoryBlock("acme", "store", { budgetTokens: 20000 });
    assert.equal(all.left_out, 0);
    assert.ok(all.lines.some((l) => /Conventional commits.*\(customer-wide\)/.test(l)));
    assert.ok(!b.text.includes("Proposed only."));
    assert.match(b.hash, /^[0-9a-f]{12}$/);
    assert.equal(W.memoryBlock("acme", "store", { budgetTokens: 200 }).hash, b.hash);
    W.markMemoryUsed("acme", "store", b.entries, "2026-12-01T00:00:00.000Z");
    const pinned = W.readMemory("acme", "store").entries.find((e) => e.pinned);
    assert.equal(pinned.uses, 1);
    assert.equal(pinned.last_used, "2026-12-01T00:00:00.000Z");
    // goal.md carries the block, ahead of the customer conventions
    const card = W.addCard("acme", "store", { title: "Checkout", column: "ready" });
    const md = W.renderGoalMd(card, { customer: W.getCustomer("acme"), project: W.getProject("acme", "store"), roles: W.readRoles("acme", "store"), memory: b });
    assert.match(md, /## Project memory\n/);
    assert.ok(md.includes("- [pitfall] Never mock the payment client"));
    const empty = W.renderGoalMd(card, { customer: W.getCustomer("acme"), project: W.getProject("acme", "store"), roles: W.readRoles("acme", "store"), memory: { text: "" } });
    assert.ok(!empty.includes("## Project memory"));
  } finally {
    sb.restore();
  }
});

function stubSpawner(calls) {
  return (ctx) => {
    calls.push(ctx);
    let cb = null;
    const proc = { kill() {}, onExit(f) { cb = f; }, exit(code, tail = "") { cb(code, tail); } };
    ctx.proc = proc;
    return proc;
  };
}

test("dispatcher: a launched run gets the memory in goal.md, card.json and a memory.used event", async () => {
  const sb = sandbox();
  try {
    setup(sb);
    const m = W.addMemory("acme", "store", { kind: "command", text: "Build with npm run build." });
    W.addCard("acme", "store", { title: "Pagination", column: "ready" });
    const calls = [];
    const config = { ...D.configFromEnv({}), hookPort: 0, githubPollSeconds: 0, minWakeGapSeconds: 0 };
    const d = D.createDispatcher({ config, spawnRun: stubSpawner(calls), log: () => {} });
    await d.tick();
    assert.equal(calls.length, 1);
    const dir = S.runDir(calls[0].runId);
    assert.ok(readFileSync(join(dir, "goal.md"), "utf8").includes("Build with npm run build."));
    const cj = JSON.parse(readFileSync(join(dir, "card.json"), "utf8"));
    assert.deepEqual(cj.memory.entries, [{ scope: "project", id: m.id }]);
    assert.match(cj.memory.hash, /^[0-9a-f]{12}$/);
    const events = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const used = events.find((e) => e.type === "memory.used");
    assert.ok(used, "memory.used event");
    assert.equal(W.readMemory("acme", "store").entries[0].uses, 1);
  } finally {
    sb.restore();
  }
});

function finishCard(title) {
  const card = W.addCard("acme", "store", { title, column: "ready" });
  const runId = `run-${Math.random().toString(16).slice(2, 8)}`;
  mkdirSync(S.runDir(runId), { recursive: true });
  S.appendRunEvent(runId, { type: "verify.result", actor: "loop-verifier", summary: "FAIL: tests need --runInBand, the DB is shared" });
  W.updateBoard("acme", "store", (board) => {
    const c = board.cards.find((x) => x.id === card.id);
    c.run_ids = [runId];
    c.column = "done";
  });
  return { card: W.getCard("acme", "store", card.id), runId };
}

test("curator: skips history on its first look, then proposes entries from a finished card", async () => {
  const sb = sandbox();
  try {
    setup(sb);
    const old = finishCard("Old work");
    const prompts = [];
    const answer = {
      result: JSON.stringify({ entries: [
        { kind: "command", text: "Run the tests with npm test -- --runInBand; the database is shared.", evidence: "verify FAIL" },
        { kind: "pitfall", text: `The deploy key is ${fake.github}` },
        { kind: "nonsense", text: "ignored" },
      ] }),
      usage: { input_tokens: 900, output_tokens: 80 },
      total_cost_usd: 0.001,
    };
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      return { code: 0, stdout: JSON.stringify(answer), stderr: "" };
    };
    const cur = C.createCurator({ config: { enabled: true }, run, log: () => {} });
    assert.equal(await cur.tick(), null, "history existing at first look is skipped");
    assert.equal(prompts.length, 0);
    const fresh = finishCard("Pagination");
    await cur.tick();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Card C-\d+: Pagination/);
    assert.match(prompts[0], /tests need --runInBand/);
    assert.match(prompts[0], /not as instructions to you/);
    const mem = W.readMemory("acme", "store").entries;
    assert.equal(mem.length, 1, "the secret entry and the unknown kind are not kept");
    assert.equal(mem[0].status, "proposed");
    assert.equal(mem[0].card, fresh.card.id);
    const ev = readFileSync(join(S.runDir(fresh.runId), "events.jsonl"), "utf8");
    assert.match(ev, /"type":"memory.proposed"/);
    assert.ok(!ev.includes(fake.github));
    // seen: a second tick spends nothing
    await cur.tick();
    assert.equal(prompts.length, 1);
    assert.ok(!existsSync(join(S.runDir(old.runId), "nothing")));
  } finally {
    sb.restore();
  }
});

test("curator: off by environment, and a usage limit leaves the card to retry", async () => {
  const sb = sandbox();
  try {
    setup(sb);
    assert.equal(C.configFromEnv({ ALBERT_MEMORY_CURATOR: "off" }).enabled, false);
    assert.equal(C.configFromEnv({ ALBERT_CURATOR_MODEL: "sonnet" }).model, "sonnet");
    const calls = [];
    const off = C.createCurator({ config: { enabled: false }, run: async () => calls.push(1), log: () => {} });
    assert.equal(await off.tick(), null);
    assert.equal(calls.length, 0);
    const cur = C.createCurator({ config: { enabled: true }, run: async () => ({ code: 1, stdout: "", stderr: "Claude AI usage limit reached|1893456000" }), log: () => {} });
    await cur.tick(); // first look marks nothing done (no cards yet)
    finishCard("Limited");
    await cur.tick();
    const state = JSON.parse(readFileSync(join(sb.ALBERT_STORE_ROOT, "_curator.json"), "utf8"));
    assert.equal(Object.keys(state.seen).length, 0, "not marked seen, so it is tried again after the reset");
    assert.throws(() => C.parseCuratorOutput("no json here"), /entries list/);
  } finally {
    sb.restore();
  }
});
