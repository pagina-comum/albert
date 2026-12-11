// The console server against generated demo data: run list, run detail, trace, workspace and
// board endpoints, board-write protections, the world mount and path traversal guards.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "albert-console-"));
const port = 41000 + Math.floor(Math.random() * 20000);
const base = `http://127.0.0.1:${port}`;
let proc;

before(async () => {
  execFileSync(process.execPath, [join(repo, "tools/make-demo-data.mjs"), out], { stdio: "pipe" });
  proc = spawn(process.execPath, [
    join(repo, "console/server.mjs"), "--port", String(port), "--store", join(out, "agent-runs"),
    "--projects", join(out, "projects"), "--workspace", join(out, "workspace"),
    "--agents", join(repo, "harness/agents"), "--world", join(out, "no-world"), "--allow-board-writes",
  ], { stdio: "pipe" });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(base + "/api/config");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("console did not start");
});

after(() => {
  proc?.kill();
  rmSync(out, { recursive: true, force: true });
});

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("runs list includes the sleeping run", async () => {
  const { body } = await get("/api/runs");
  assert.ok(body.runs.some((r) => r.id === "run-5a61f0" && r.status === "sleeping"));
});

test("trace pairs spans and marks open ones", async () => {
  const { body } = await get("/api/runs/run-7f3ac2/trace");
  const open = body.spans.filter((s) => s.open).map((s) => s.actor);
  assert.ok(open.includes("loop-worker") && open.includes("loop-designer"));
  assert.ok(body.marks.some((m) => m.type === "thought"));
  const otlp = await get("/api/runs/run-5a61f0/trace.otlp.json");
  const spans = otlp.body.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 3);
  assert.match(spans[0].traceId, /^[0-9a-f]{32}$/);
});

test("workspace and board endpoints, without secrets", async () => {
  const ws = await get("/api/workspace");
  assert.equal(ws.body.customers.length, 2);
  const b = await get("/api/customers/acme/projects/store/board");
  assert.equal(b.status, 200);
  assert.ok(b.body.board.cards.length >= 4);
  assert.ok(!JSON.stringify(b.body.schedules).includes("secret"));
  assert.equal((await get("/api/customers/acme/projects/nope/board")).status, 404);
});

test("board writes need the header and keep the dispatcher's columns", async () => {
  const url = base + "/api/customers/acme/projects/store/cards";
  const noHeader = await fetch(url, { method: "POST", body: JSON.stringify({ title: "x" }) });
  assert.equal(noHeader.status, 403);
  const ok = await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ title: "y", column: "in_progress" }) });
  const card = (await ok.json()).card;
  assert.equal(card.column, "backlog", "a person cannot create a card straight into in_progress");
  assert.equal(card.initiator, "human");
  const move = await fetch(`${url}/${card.id}/move`, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ to: "review" }) });
  assert.equal(move.status, 400);
});

test("config reports no world, and traversal is refused", async () => {
  const c = await get("/api/config");
  assert.equal(c.body.world, false);
  assert.equal((await get("/api/runs/..%2F..%2Fetc/trace")).status, 400);
  assert.equal((await get("/world/..%2F..%2Fpackage.json")).status, 400);
});

test("dispatcher state is served", async () => {
  const d = await get("/api/dispatcher");
  assert.equal(d.body.present, true);
});

test("a foreign Host header is refused (DNS rebinding guard)", async () => {
  const { request } = await import("node:http");
  const status = (host) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/config", headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(await status("evil.example:" + port), 421);
  assert.equal(await status("localhost:" + port), 200);
  assert.equal(await status("[::1]:" + port), 200);
});

test("looks: defaults for the roster, guarded writes, reset", async () => {
  const l = await get("/api/looks");
  assert.ok(l.body.catalog.bodies.includes("owl"));
  assert.equal(l.body.looks["loop-worker"].color, "coral", "the demo customizes the worker");
  assert.equal(l.body.looks["loop-qa"].customized, false);
  const url = base + "/api/looks/loop-qa";
  assert.equal((await fetch(url, { method: "POST", body: JSON.stringify({ body: "owl" }) })).status, 403);
  const bad = await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ body: "dragon" }) });
  assert.equal(bad.status, 400);
  const ok = await (await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ body: "owl" }) })).json();
  assert.equal(ok.look.body, "owl");
  assert.equal(ok.look.customized, true);
  const reset = await (await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ reset: true }) })).json();
  assert.equal(reset.look.customized, false);
  assert.equal((await get("/api/looks/..%2Fx")).status, 400);
});

test("floors: runs carry their project's floor, images are served safely", async () => {
  const runs = (await get("/api/runs")).body.runs;
  const store = runs.find((r) => r.id === "run-7f3ac2");
  assert.equal(store.customer_id, "acme");
  assert.equal(store.background.source, "customer", "acme/store inherits acme's office");
  const widgets = runs.find((r) => r.id === "run-4b19de");
  assert.equal(widgets.background.image, "widgetworks.png");
  const img = await fetch(base + "/api/backgrounds/widgetworks.png");
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(img.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(base + "/api/backgrounds/..%2Fworkspace.json")).status, 400);
  assert.equal((await fetch(base + "/api/backgrounds/workspace.json")).status, 400);
  const list = (await get("/api/backgrounds")).body;
  assert.deepEqual(list.images, ["widgetworks.png"]);

  const bgUrl = base + "/api/customers/globex/projects/site/background";
  assert.equal((await fetch(bgUrl, { method: "POST", body: JSON.stringify({ preset: "dots" }) })).status, 403);
  const set = await fetch(bgUrl, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ preset: "dots" }) });
  assert.equal(set.status, 200);
  const ws = (await get("/api/workspace")).body;
  assert.equal(ws.projects.find((p) => p.id === "site").effective_background.preset, "dots");
  const clear = await fetch(bgUrl, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ clear: true }) });
  assert.equal(clear.status, 200);
  const ws2 = (await get("/api/workspace")).body;
  assert.equal(ws2.projects.find((p) => p.id === "site").effective_background.preset, "night", "falls back to globex's night");
  const badImg = await fetch(base + "/api/customers/acme/background", { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ image: "../../etc/passwd.png" }) });
  assert.equal(badImg.status, 400);
});
