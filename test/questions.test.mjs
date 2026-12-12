// The product owner's todos for you: a message to it becomes cards or questions, your answers
// go back to it, and it then writes the backlog. A test double stands in for claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "./_helpers.mjs";

const W = await import("../harness/runtime/_workspace.mjs");
const I = await import("../harness/runtime/_instruct.mjs");
const P = await import("../harness/runtime/_product.mjs");

function withProject(fn) {
  const sb = sandbox();
  return Promise.resolve()
    .then(() => {
      W.addCustomer("acme", { name: "Acme" });
      W.addProject("acme", "shop", { path: sb.ALBERT_PROJECTS_DIR });
      return fn(sb);
    })
    .finally(() => sb.restore());
}

const QUESTIONS = {
  reply: "Before I plan saved carts I need two answers.",
  cards: [],
  questions: {
    title: "Questions about saved carts",
    orientation: "I would start with signed-in shoppers only and keep carts for 30 days.",
    items: [
      { q: "Who can save a cart?", why: "Guests need a different store.", options: ["signed-in only", "guests too"], suggested: "signed-in only" },
      { q: "How long are carts kept?", suggested: "30 days" },
    ],
  },
};
const PLAN = {
  reply: "Planned saved carts for signed-in shoppers.",
  cards: [
    { title: "Save a cart for later", goal: "Signed-in shoppers keep a cart.", success_criteria: "- save and reload shows the items", priority: 1, labels: ["api"] },
    { title: "Expire carts after 30 days", goal: "Old carts go away.", priority: 3 },
  ],
  questions: null,
};

/** A stand-in for claude -p --output-format json that answers from a script of objects. */
function scripted(answers) {
  const prompts = [];
  return {
    prompts,
    run: async ({ prompt }) => {
      prompts.push(prompt);
      const next = answers.shift();
      return { code: 0, stdout: JSON.stringify({ type: "result", result: "```json\n" + JSON.stringify(next) + "\n```", usage: { input_tokens: 900, output_tokens: 300 }, total_cost_usd: 0.01 }), stderr: "" };
    },
  };
}

test("ask me first: the product owner sends a todo with questions and orientation", () => withProject(async () => {
  const fake = scripted([QUESTIONS, PLAN]);
  const desk = P.createProductDesk({ run: fake.run });
  const msg = I.submitInstruction({ text: "Let shoppers save carts", action: "po", mode: "questions", target: { customer: "acme", project: "shop" } });
  assert.equal(msg.status, "applied");
  assert.equal(msg.po.status, "queued");
  await desk.tick();
  assert.match(fake.prompts[0], /Mode: questions/);
  assert.match(fake.prompts[0], /Let shoppers save carts/);

  const done = I.readInstructions().find((x) => x.id === msg.id);
  assert.equal(done.po.status, "done");
  assert.ok(done.po.todo, "a todo card was made");
  const todo = W.getCard("acme", "shop", done.po.todo);
  assert.equal(todo.kind, "questions");
  assert.equal(todo.column, "needs_you");
  assert.equal(todo.role, null);
  assert.equal(todo.questions.length, 2);
  assert.match(todo.orientation, /signed-in shoppers/);
  assert.match(todo.ask, /2 of 2 question/);

  // Nobody can start or move a todo; the dispatcher never sees it as work.
  assert.throws(() => W.moveCard("acme", "shop", todo.id, "ready", { by: "user" }), /todo for you/);

  // One answer by text: the card stays open with the other question.
  const a1 = I.submitInstruction({ text: "Signed-in only for now", action: "answer", target: { customer: "acme", project: "shop", card: todo.id } });
  assert.match(a1.result, /1 of 2 answered/);
  assert.equal(W.getCard("acme", "shop", todo.id).column, "needs_you");

  // "Go with your suggestions" closes it and hands everything back to the product owner.
  const a2 = I.submitInstruction({ text: "Go with your suggestions", action: "answer", finish: true, target: { customer: "acme", project: "shop", card: todo.id } });
  assert.match(a2.result, /went back to the product owner/);
  const closed = W.getCard("acme", "shop", todo.id);
  assert.equal(closed.column, "done");
  assert.equal(closed.questions[1].answer, "30 days");
  assert.equal(closed.questions[1].assumed, true);

  const follow = I.openPoMessages()[0];
  assert.equal(follow.po.mode, "plan");
  assert.match(follow.text, /Signed-in only for now/);
  assert.match(follow.text, /Let shoppers save carts/);

  await desk.tick();
  assert.match(fake.prompts[1], /Mode: plan/);
  const board = W.readBoard("acme", "shop").cards;
  const added = board.filter((c) => c.history[0].by === "product-owner" && !c.kind);
  assert.deepEqual(added.map((c) => c.title), ["Save a cart for later", "Expire carts after 30 days"]);
  assert.ok(added.every((c) => c.column === "backlog" && c.role === null), "cards land unassigned in BACKLOG");
}));

test("numbered replies answer several questions at once", () => withProject(() => {
  const card = W.askOwner("acme", "shop", { questions: [{ q: "One?" }, { q: "Two?" }, { q: "Three?" }] });
  assert.deepEqual(W.parseAnswers(card, "1. yes\n2) blue\n   and green\nQ3: later"), { Q1: "yes", Q2: "blue\n   and green", Q3: "later" });
  assert.deepEqual(W.parseAnswers(card, "just this"), { Q1: "just this" });
  const r = W.answerQuestions("acme", "shop", card.id, "1. yes\n2. blue\n3. later");
  assert.equal(r.complete, true);
  assert.equal(r.card.column, "done");
  assert.throws(() => W.answerQuestions("acme", "shop", card.id, "again"), /already answered/);
}));

test("a malformed answer is retried once, then the message fails with the reason", () => withProject(async () => {
  let calls = 0;
  const desk = P.createProductDesk({ run: async () => ((calls += 1), { code: 0, stdout: "I think we should talk.", stderr: "" }) });
  const msg = I.submitInstruction({ text: "Plan search", action: "po", target: { customer: "acme", project: "shop" } });
  await desk.tick();
  assert.equal(I.readInstructions().find((x) => x.id === msg.id).po.status, "queued");
  await desk.tick();
  const it = I.readInstructions().find((x) => x.id === msg.id);
  assert.equal(it.po.status, "failed");
  assert.match(it.result, /JSON/);
  assert.equal(calls, 2);
}));

test("without credentials, or over budget, a message waits and says why", () => withProject(async () => {
  let calls = 0;
  const run = async () => ((calls += 1), { code: 0, stdout: "{}", stderr: "" });
  const msg = I.submitInstruction({ text: "Plan search", action: "po", target: { customer: "acme", project: "shop" } });
  await P.createProductDesk({ run, config: { paused: true, pausedReason: "no Claude credentials" } }).tick();
  let it = I.readInstructions().find((x) => x.id === msg.id);
  assert.equal(it.po.status, "waiting");
  assert.match(it.po.reason, /credentials/);
  W.setSpendControls("acme", "shop", { paused: true, paused_reason: "holiday" });
  await P.createProductDesk({ run }).tick();
  it = I.readInstructions().find((x) => x.id === msg.id);
  assert.match(it.po.reason, /paused/);
  assert.equal(calls, 0);
}));

test("in questions mode cards are dropped; a plan that mentions rate limits is not a usage limit", () => {
  const out = P.parsePoOutput(JSON.stringify({ ...QUESTIONS, cards: [{ title: "x" }] }), "questions");
  assert.equal(out.cards.length, 0);
  assert.throws(() => P.parsePoOutput(JSON.stringify(PLAN), "questions"), /no questions/);
  const plan = P.parsePoOutput(JSON.stringify({ reply: "", cards: [{ title: "Add API rate limit handling" }] }), "plan");
  assert.equal(plan.cards[0].title, "Add API rate limit handling");
});

test("the needs-you email carries the questions, and a numbered reply answers them", () => withProject(async () => {
  const N = await import("../harness/runtime/_notify.mjs");
  const card = W.askOwner("acme", "shop", { title: "Questions about search", orientation: "Start with titles only.", questions: [{ q: "Search descriptions too?", suggested: "no" }, { q: "Typo tolerance?", suggested: "yes" }] });
  const ev = N.detect({}).find((e) => e.ref?.card === card.id);
  assert.match(ev.title, /^Questions for you/);
  assert.match(ev.text, /1\. Search descriptions too\?/);
  assert.match(ev.text, /Suggested: yes/);
  assert.match(ev.text, /Start with titles only/);
  const reply = I.submitInstruction({ source: "email", from: "you@example.com", text: "1. yes, descriptions too\n2. yes", action: "answer", target: { customer: "acme", project: "shop", card: card.id } }, { by: "email" });
  assert.match(reply.result, /went back to the product owner/);
  assert.deepEqual(W.getCard("acme", "shop", card.id).questions.map((q) => q.answer), ["yes, descriptions too", "yes"]);
}));

test("the dispatcher's tick hands messages to the product desk", () => withProject(async () => {
  const D = await import("../harness/runtime/_dispatch.mjs");
  let ticks = 0;
  const d = D.createDispatcher({ config: { ...D.configFromEnv({}), hookPort: 0, githubPollSeconds: 0 }, productDesk: { tick: () => { ticks += 1; }, busy: false }, log: () => {} });
  await d.tick();
  assert.equal(ticks, 1);
}));
