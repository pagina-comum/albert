// Agent looks and floors: the catalog's validators, defaults for every agent, the workspace
// storage (only _workspace.mjs writes), and the project-over-customer background rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const L = await import(new URL("_looks.mjs", RUNTIME).href);

test("every agent gets a valid default look, stable for unknown names", () => {
  for (const name of Object.keys(L.DEFAULT_LOOKS)) assert.deepEqual(L.validateLook(L.defaultLook(name)), L.defaultLook(name));
  const a = L.defaultLook("someone-new");
  assert.deepEqual(a, L.defaultLook("someone-new"), "same name, same face");
  assert.ok(L.BODIES.includes(a.body) && L.EYES.includes(a.eyes) && L.ACCESSORIES.includes(a.accessory));
});

test("looks are validated field by field", () => {
  assert.deepEqual(L.validateLook({ body: "owl", color: "#12ab34" }), { body: "owl", color: "#12ab34" });
  assert.throws(() => L.validateLook({ body: "dragon" }), /body must be one of/);
  assert.throws(() => L.validateLook({ color: "red; background:url(x)" }), /color must be/);
  assert.throws(() => L.validateLook({ hat: "crown" }), /unknown look field/);
  assert.throws(() => L.validateLook([]), /a look is an object/);
});

test("a hand-edited looks file with a typo falls back instead of breaking", () => {
  const out = L.effectiveLooks({ "loop-qa": { body: "nope" }, "../x": { body: "owl" } }, ["loop-qa"]);
  assert.equal(out["loop-qa"].body, L.defaultLook("loop-qa").body);
  assert.equal(out["../x"], undefined, "invalid agent names are dropped");
});

test("background images must be plain names with an image extension", () => {
  assert.equal(L.backgroundImageName("dusk.png"), "dusk.png");
  for (const bad of ["../workspace.json", "a/b.png", "x.svg", ".hidden.png", "x..png"]) {
    assert.throws(() => L.backgroundImageName(bad), undefined, bad);
  }
  assert.deepEqual(L.validateBackground({ preset: "night", tint: "sky" }), { preset: "night", tint: "#4c9dff", image: null });
  assert.equal(L.validateBackground(null), null);
  assert.throws(() => L.validateBackground({ preset: "lava" }), /preset must be one of/);
});

test("workspace stores looks and floors; the project's floor wins", async () => {
  const sb = sandbox();
  try {
    const W = await import(new URL(`_workspace.mjs?looks=${Date.now()}`, RUNTIME).href);
    W.addCustomer("acme", { name: "Acme" });
    W.addProject("acme", "store", { path: "acme-store" });
    assert.equal(W.projectBackground("acme", "store").source, "default");
    W.setCustomerBackground("acme", { preset: "office", tint: "#f5b300" });
    assert.deepEqual(W.projectBackground("acme", "store"), { preset: "office", tint: "#f5b300", image: null, source: "customer" });
    W.setProjectBackground("acme", "store", { preset: "garden" });
    assert.equal(W.projectBackground("acme", "store").preset, "garden");
    assert.equal(W.projectBackground("acme", "store").source, "project");
    W.setProjectBackground("acme", "store", null);
    assert.equal(W.projectBackground("acme", "store").source, "customer", "clearing the project falls back to the customer");
    assert.throws(() => W.setProjectBackground("acme", "nope", { preset: "grid" }), /no such project/);

    W.setLook("loop-worker", { body: "cat" });
    W.setLook("loop-worker", { color: "rose" });
    assert.deepEqual(W.readLooks()["loop-worker"], { body: "cat", color: "rose" }, "patches merge");
    W.setLook("loop-worker", null);
    assert.equal(W.readLooks()["loop-worker"], undefined, "null resets to the default");
    assert.throws(() => W.setLook("../evil", { body: "owl" }), /invalid agent name/);
    assert.equal(W.backgroundImagePath("../x.png"), null);
  } finally {
    sb.restore();
  }
});

test("Amalia, the orchestrator, is the queen of all the monsters and the only one crowned", () => {
  assert.ok(L.BODIES.includes("queen") && L.MONSTERS.includes("queen"), "queen is a body anyone may pick");
  assert.equal(L.defaultLook("albert").body, "queen");
  const crowned = Object.entries(L.DEFAULT_LOOKS).filter(([, v]) => v.accessory === "crown" || v.body === "queen").map(([k]) => k);
  assert.deepEqual(crowned, ["albert"], "no other agent wears a crown by default");
});
