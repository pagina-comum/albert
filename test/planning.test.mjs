// Planning a board: editing cards after they exist, dependencies the dispatcher respects,
// project role policy, the planning brief, and who is recorded as having planned what.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox } from "./_helpers.mjs";

const W = await import("../harness/runtime/_workspace.mjs");
const D = await import("../harness/runtime/_dispatch.mjs");

function withBoard(fn) {
  const sb = sandbox();
  try {
    W.addCustomer("acme", { name: "Acme", timezone: "UTC" });
    W.addProject("acme", "shop", { path: "shop" });
    W.setRoles("acme", "shop", { allowed_roles: ["worker", "designer"], model_cap: "sonnet" });
    return fn();
  } finally {
    sb.restore();
  }
}

test("updateCard assigns, orders and records who planned it", () => withBoard(() => {
  const api = W.addCard("acme", "shop", { title: "Orders API" }, { by: "product-owner" });
  const page = W.addCard("acme", "shop", { title: "Orders page" }, { by: "product-owner" });
  assert.equal(api.history[0].by, "product-owner");
  const c = W.updateCard("acme", "shop", page.id, { role: "designer", priority: 2, depends_on: [api.id] }, { by: "project-manager", note: "needs the API" });
  assert.equal(c.role, "designer");
  assert.deepEqual(c.depends_on, [api.id]);
  const h = c.history[c.history.length - 1];
  assert.equal(h.by, "project-manager");
  assert.equal(h.from, h.to);
  assert.match(h.note, /assigned to designer; priority 2; after C-1: needs the API/);
  // unassign
  assert.equal(W.updateCard("acme", "shop", page.id, { role: null }).role, null);
}));

test("updateCard refuses what planning may not touch", () => withBoard(() => {
  const a = W.addCard("acme", "shop", { title: "A" });
  const b = W.addCard("acme", "shop", { title: "B", depends_on: [a.id] });
  assert.throws(() => W.updateCard("acme", "shop", a.id, { role: "devops" }), /not allowed in acme\/shop/);
  assert.throws(() => W.updateCard("acme", "shop", a.id, { depends_on: [b.id] }), /loop/);
  assert.throws(() => W.updateCard("acme", "shop", a.id, { depends_on: [a.id] }), /itself/);
  assert.throws(() => W.updateCard("acme", "shop", a.id, { depends_on: ["C-99"] }), /no card/);
  assert.throws(() => W.updateCard("acme", "shop", a.id, { merge_policy: "auto_on_signoff" }), /cannot change merge_policy/);
  assert.throws(() => W.updateCard("acme", "shop", a.id, {}), /nothing to change/);
  assert.throws(() => W.addCard("acme", "shop", { title: "C", role: "devops" }), /not allowed/);
  // once a run owns a card, its goal.md is the contract
  W.moveCard("acme", "shop", a.id, "in_progress", { by: "dispatcher" });
  assert.throws(() => W.updateCard("acme", "shop", a.id, { priority: 1 }), /only backlog, ready and blocked/);
}));

test("the dispatcher waits for a card's dependencies", () => withBoard(() => {
  const a = W.addCard("acme", "shop", { title: "API", priority: 3 });
  const b = W.addCard("acme", "shop", { title: "Page", priority: 1, depends_on: [a.id] });
  W.moveCard("acme", "shop", a.id, "ready");
  W.moveCard("acme", "shop", b.id, "ready");
  let cards = W.readBoard("acme", "shop").cards;
  assert.equal(D.pickCard(cards).id, a.id, "the higher-priority card waits for its dependency");
  assert.deepEqual(W.waitingOn(W.readBoard("acme", "shop"), cards[1]), [a.id]);
  W.moveCard("acme", "shop", a.id, "done", { by: "dispatcher" });
  cards = W.readBoard("acme", "shop").cards;
  assert.equal(D.pickCard(cards).id, b.id);
  assert.match(W.renderGoalMd(cards[1], { project: W.getProject("acme", "shop"), roles: W.readRoles("acme", "shop") }), /builds_on: C-1/);
}));

test("projectBrief gives a planner everything in one read", () => withBoard(() => {
  const a = W.addCard("acme", "shop", { title: "A", role: "worker" });
  W.addCard("acme", "shop", { title: "B", depends_on: [a.id] });
  const brief = W.projectBrief("acme", "shop");
  assert.equal(brief.customer.timezone, "UTC");
  assert.deepEqual(brief.roles.allowed_roles, ["worker", "designer"]);
  assert.equal(brief.counts.backlog, 2);
  assert.deepEqual(brief.cards[1].waiting_on, [a.id]);
  assert.throws(() => W.projectBrief("acme", "nope"), /no such project/);
}));

test("the CLI never writes as the dispatcher", () => withBoard(() => {
  const out = [];
  W.cli(["card", "add", "acme", "shop", "--title", "X", "--by", "dispatcher"], (o) => out.push(o));
  assert.equal(out[0].history[0].by, "user");
  W.cli(["card", "update", "acme", "shop", out[0].id, "--json", '{"role":"worker"}', "--by", "project-manager"], (o) => out.push(o));
  assert.equal(out[1].history.at(-1).by, "project-manager");
}));
