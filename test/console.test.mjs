// The console server against generated demo data: run list, run detail, trace, workspace and
// board endpoints, board-write protections, the world mount and path traversal guards.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "albert-console-"));
// The server picks a free port (--port 0) and prints it: a random port can fall in a range
// Windows reserves, and then the console never starts.
let base;
let proc;

before(async () => {
  execFileSync(process.execPath, [join(repo, "tools/make-demo-data.mjs"), out], { stdio: "pipe" });
  mkdirSync(join(out, "code", "shop"), { recursive: true });
  proc = spawn(process.execPath, [
    join(repo, "console/server.mjs"), "--port", "0", "--store", join(out, "agent-runs"),
    "--projects", join(out, "projects"), "--workspace", join(out, "workspace"),
    "--agents", join(repo, "harness/agents"), "--world", join(out, "no-world"), "--allow-board-writes",
  ], { stdio: "pipe", env: { ...process.env, ALBERT_PROJECTS_DIR: join(out, "code") } });
  let output = "";
  base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`console did not start:\n${output}`)), 30000);
    const read = (d) => {
      output += d;
      const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    proc.stdout.on("data", read);
    proc.stderr.on("data", read);
    proc.on("exit", (code) => reject(new Error(`console exited ${code}:\n${output}`)));
  });
  await fetch(base + "/api/config");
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
  assert.equal(ws.body.customers.length, 3);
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
  const port = new URL(base).port;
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

const postJson = async (p, body, headers = { "X-Albert-Board": "1" }) => {
  const r = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("setup: customers and projects from the console, folders under the projects root only", async () => {
  assert.equal((await postJson("/api/customers", { id: "initech", name: "Initech" }, {})).status, 403);
  assert.equal((await postJson("/api/customers", { id: "Bad Id" })).status, 400);
  assert.equal((await postJson("/api/customers", { id: "initech", name: "Initech", timezone: "Mars/Olympus" })).status, 400);
  const c = await postJson("/api/customers", { id: "initech", name: "Initech", timezone: "Europe/Lisbon", allowed_hours: "08:00-20:00", days: "1-5", week_tokens: 1000000 });
  assert.equal(c.status, 201);
  assert.equal(c.body.customer.allowed_hours.start, "08:00");
  assert.equal((await postJson("/api/customers", { id: "initech" })).status, 409);
  const folders = await get("/api/project-folders");
  assert.deepEqual(folders.body.folders, ["shop"]);
  for (const bad of ["../agent-runs", "/etc", "missing"]) {
    assert.equal((await postJson("/api/customers/initech/projects", { id: "evil", path: bad })).status, 400, bad);
  }
  assert.equal((await postJson("/api/customers/initech/projects", { id: "shop", path: "shop", allowed_roles: ["wizard"] })).status, 400);
  const p = await postJson("/api/customers/initech/projects", { id: "shop", path: "shop", name: "Shop", allowed_roles: ["worker", "designer"], model_cap: "sonnet" });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.project.path, "shop");
  assert.deepEqual(p.body.roles.allowed_roles, ["worker", "designer"]);
  const ws = await get("/api/workspace");
  assert.ok(ws.body.projects.some((x) => x.customer === "initech" && x.id === "shop"));
});

test("planning a card from the console: assign, depend, and the board says what waits", async () => {
  const url = "/api/customers/initech/projects/shop";
  const a = (await postJson(url + "/cards", { title: "API" })).body.card;
  const b = (await postJson(url + "/cards", { title: "Page" })).body.card;
  const r = await postJson(`${url}/cards/${b.id}`, { role: "designer", priority: 1, depends_on: [a.id], merge_policy: "auto_on_signoff" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.card.role, "designer");
  assert.equal(r.body.card.policy.merge_policy, "none", "policy is not a planning field");
  assert.equal(r.body.card.history.at(-1).by, "console");
  assert.equal((await postJson(`${url}/cards/${a.id}`, { role: "devops" })).status, 400);
  assert.equal((await postJson(`${url}/cards/${a.id}`, { depends_on: [b.id] })).status, 400);
  const board = await get(url + "/board");
  assert.deepEqual(board.body.board.cards.find((c) => c.id === b.id).waiting_on, [a.id]);
});

test("the product team is on the roster as planners", async () => {
  const roster = await get("/api/roster");
  const names = (roster.body.agents || roster.body).map((x) => x.name);
  assert.ok(names.includes("loop-product-owner") && names.includes("loop-project-manager"));
  const looks = await get("/api/looks");
  assert.equal(looks.body.looks["loop-product-owner"].accessory, "bow");
});

test("board changes made outside the console still stream after new projects appear", async () => {
  // Regression: Node's recursive fs.watch on Linux went quiet for existing project folders
  // once a new customer or project folder was created; the workspace poll covers it.
  const ctrl = new AbortController();
  const res = await fetch(base + "/events", { signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = "";
  const done = (async () => {
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      const { value, done: end } = await reader.read();
      if (end) break;
      text += dec.decode(value);
      if (/event: board\ndata: \{"customer":"acme","project":"store"\}/.test(text)) return true;
    }
    return false;
  })();
  await new Promise((r) => setTimeout(r, 300));
  execFileSync(process.execPath, [join(repo, "harness/runtime/_workspace.mjs"), "card", "add", "acme", "store", "--title", "from the CLI"], {
    env: { ...process.env, ALBERT_WORKSPACE_ROOT: join(out, "workspace") }, stdio: "pipe",
  });
  const seen = await done;
  ctrl.abort();
  assert.ok(seen, "a board event for acme/store arrived");
});

test("office: every project is a room with its team and their moods", async () => {
  const { status, body } = await get("/api/office");
  assert.equal(status, 200);
  const rooms = body.customers.flatMap((c) => c.projects.map((p) => ({ key: `${c.id}/${p.id}`, ...p })));
  // five demo projects, plus any an earlier test in this file created
  assert.ok(rooms.length >= 5, `${rooms.length} rooms`);
  const store = rooms.find((r) => r.key === "acme/store");
  // the product owner's questions about saved carts wait on you, which outranks running
  assert.equal(store.status, "needs_you");
  const by = Object.fromEntries(store.team.map((m) => [m.agent, m.state]));
  assert.equal(by["loop-worker"], "working");
  assert.equal(by["loop-verifier-dev"], "happy", "a reviewer who just passed work is happy");
  assert.equal(by["loop-devops"], "angry", "a blocked card's agent is angry");
  assert.ok(!store.team.some((m) => m.agent === "controller"), "the harness is not a team member");
  const orders = rooms.find((r) => r.key === "tagus/orders");
  assert.equal(Object.fromEntries(orders.team.map((m) => [m.agent, m.state]))["loop-verifier-dev"], "angry", "a failed verify shows");
  assert.ok(orders.team.some((m) => m.agent === "loop-product-owner"), "the product team joins when it planned cards");
  assert.equal(rooms.find((r) => r.key === "acme/widgets").status, "paused");
  assert.ok(rooms.find((r) => r.key === "acme/widgets").team.every((m) => m.state === "sleeping"), "a paused room sleeps");
  assert.equal(rooms.find((r) => r.key === "globex/site").status, "sleeping");
  assert.equal(body.totals.teams, rooms.length);
  assert.equal(body.totals.running_rooms, 2);
});

test("office team detail: the board in lanes, the roles and a team feed you can write to", async () => {
  const { status, body } = await get("/api/office/tagus/orders");
  assert.equal(status, 200);
  assert.equal(body.room.id, "orders");
  assert.deepEqual(Object.keys(body.lanes), ["backlog", "ready", "in_progress", "needs_you", "blocked", "done"]);
  assert.ok(body.lanes.in_progress.length >= 2, "both live cards are in DOING");
  assert.ok(body.lanes.backlog.some((c) => c.by === "product-owner"), "the product owner's card shows who added it");
  assert.ok(Array.isArray(body.roles) && body.roles.length > 0);
  assert.ok(body.feed.some((f) => f.kind === "board" && f.who === "dispatcher"), "board moves are in the feed");
  assert.ok(body.feed.some((f) => f.kind === "agent" && f.who === "loop-data-scientist"), "agents' thoughts are in the feed");
  assert.ok(body.feed.some((f) => f.verdict === "FAIL" && f.who === "loop-verifier-dev"), "a failed verdict is in the feed");
  // A message from the office lands on the backlog and in the feed as yours.
  const r = await fetch(base + "/api/instructions", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Albert-Board": "1" },
    body: JSON.stringify({ text: "Add a weekend surcharge column", customer: "tagus", project: "orders", action: "backlog" }),
  });
  assert.equal(r.status, 200);
  const after = (await get("/api/office/tagus/orders")).body;
  assert.ok(after.feed.some((f) => f.kind === "you" && /weekend surcharge/.test(f.text)));
  assert.ok(after.lanes.backlog.some((c) => /weekend surcharge/i.test(c.title)));
  assert.equal((await get("/api/office/tagus/nope")).status, 404);
  assert.equal((await get("/api/office/..%2Fx/orders")).status, 400);
});

test("a todo from the product owner: answered from the console, its answers go back to it", async () => {
  // The demo's acme/store has the product owner's questions about saved carts in NEEDS YOU.
  const home = (await get("/api/home")).body;
  const todo = home.needs_you.find((n) => n.kind === "questions");
  assert.ok(todo, "Home lists the todo with its questions");
  assert.equal(todo.questions.length, 3);
  assert.ok(todo.orientation);
  const office = (await get(`/api/office/${todo.customer}/${todo.project}`)).body;
  const lane = office.lanes.needs_you.find((c) => c.id === todo.card);
  assert.equal(lane.kind, "questions");
  assert.ok(office.room.team.some((m) => m.agent === "loop-product-owner"));
  assert.ok(office.feed.some((f) => f.who === "loop-product-owner" && f.todo === todo.card), "the product owner's reply names the todo");
  // Q1 from a form, then the rest with the suggestions.
  let r = await postJson("/api/instructions", { action: "answer", customer: todo.customer, project: todo.project, card: todo.card, answers: { Q1: "guests too" } });
  assert.equal(r.status, 200);
  assert.match(r.body.result.result, /1 of 3 answered/);
  r = await postJson("/api/instructions", { action: "answer", customer: todo.customer, project: todo.project, card: todo.card, finish: true });
  assert.match(r.body.result.result, /went back to the product owner/);
  const list = (await get("/api/instructions")).body.instructions;
  const back = list.find((i) => i.action === "po" && i.po?.mode === "plan");
  assert.ok(back && /guests too/.test(back.text), "the answers are queued for the product owner");
  // A message to the product owner, asking it to ask first.
  r = await postJson("/api/instructions", { text: "Add a wishlist", action: "po", mode: "questions", customer: todo.customer, project: todo.project });
  const sent = r.body.result;
  assert.equal(sent.po.status, "queued");
  assert.equal(sent.mode, "questions");
  // Dismiss needs the board guard like every write, and only takes todos.
  r = await postJson(`/api/customers/${todo.customer}/projects/${todo.project}/cards/C-1/dismiss`, {});
  assert.equal(r.status, 400);
});

test("config: one read of every setting, then edits to a customer and a project", async () => {
  assert.equal((await postJson("/api/customers", { id: "hooli", name: "Hooli" })).status, 201);
  assert.equal((await postJson("/api/customers/hooli/projects", { id: "web", path: "shop" })).status, 201);
  let setup = (await get("/api/setup")).body;
  assert.ok(setup.roles.includes("worker") && setup.tiers.includes("opus"));
  assert.ok(setup.projects_root.available && setup.projects_root.folders.includes("shop"));
  const proj = setup.projects.find((p) => p.customer === "hooli" && p.id === "web");
  assert.ok(proj.roles.allowed_roles.length && proj.integrations.github, "a project carries its team and integrations");
  assert.ok(!JSON.stringify(setup).match(/token"\s*:\s*"[^"]/i), "no secrets in the setup read");
  // edits need the board guard, and ids never change
  assert.equal((await postJson("/api/customers/hooli/settings", { name: "Hooli XYZ" }, {})).status, 403);
  assert.equal((await postJson("/api/customers/nobody/settings", { name: "x" })).status, 404);
  assert.equal((await postJson("/api/customers/hooli/settings", { timezone: "Mars/Olympus" })).status, 400);
  assert.equal((await postJson("/api/customers/hooli/settings", { allowed_hours: "9-5" })).status, 400);
  let r = await postJson("/api/customers/hooli/settings", { name: "Hooli XYZ", timezone: "Europe/Lisbon", allowed_hours: "09:00-18:00", days: "1-5", conventions: "British English" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.customer.allowed_hours, { start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5] });
  assert.equal(r.body.customer.id, "hooli");
  r = await postJson("/api/customers/hooli/settings", { allowed_hours: "" });
  assert.equal(r.body.customer.allowed_hours, null, "empty hours: any time");
  // a project's team and limits; a bad form changes nothing
  assert.equal((await postJson("/api/customers/hooli/projects/web/settings", { allowed_roles: ["wizard"] })).status, 400);
  assert.equal((await postJson("/api/customers/hooli/projects/web/settings", { allowed_roles: [] })).status, 400);
  assert.equal((await postJson("/api/customers/hooli/projects/web/settings", { name: "Renamed", wip_in_progress: 50 })).status, 400);
  assert.equal((await postJson("/api/customers/hooli/projects/web/settings", { path: "../../etc" })).status, 400);
  setup = (await get("/api/setup")).body;
  assert.equal(setup.projects.find((p) => p.customer === "hooli" && p.id === "web").name, "web", "nothing written by the rejected forms");
  r = await postJson("/api/customers/hooli/projects/web/settings", { name: "Hooli web", base_branch: "develop", allowed_roles: ["worker", "designer"], model_cap: "sonnet", telemetry: "narrated", wip_in_progress: 2, max_tokens_per_run: 1000000, relax_for_schedule: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.project.name, "Hooli web");
  assert.equal(r.body.project.base_branch, "develop");
  assert.deepEqual(r.body.roles.allowed_roles, ["worker", "designer"]);
  assert.equal(r.body.roles.model_cap, "sonnet");
  assert.equal(r.body.roles.wip.in_progress, 2);
  assert.equal(r.body.roles.budget.max_tokens_per_run, 1000000);
  assert.equal(r.body.roles.budget.max_iterations_per_run, 30, "other limits are kept");
  const ws = (await get("/api/workspace")).body;
  assert.equal(ws.customers.find((c) => c.id === "hooli").name, "Hooli XYZ", "the workspace list follows the rename");
});

test("office: agents with no open cards are in the lounge, the rest keep their desks", async () => {
  const office = (await get("/api/office")).body;
  const team = office.customers.find((c) => c.id === "acme").projects.find((p) => p.id === "store").team;
  for (const m of team) {
    assert.equal(typeof m.todos, "number");
    assert.equal(m.lounge, m.todos === 0 && !["working", "waiting"].includes(m.state), `${m.agent}: ${m.state}, ${m.todos} todos`);
  }
  assert.ok(team.some((m) => m.lounge), "someone is on a break");
  assert.ok(team.filter((m) => m.state === "working").every((m) => !m.lounge), "working agents never are");
  const worker = team.find((m) => m.agent === "loop-worker");
  assert.ok(worker.todos > 0 && worker.next_todo, "a todo count and the next one");
  assert.equal(office.totals.lounge, office.customers.flatMap((c) => c.projects.flatMap((p) => p.team)).filter((m) => m.lounge).length);
});

test("agent audit: JSON, Markdown download and name guard", async () => {
  const list = (await get("/api/audit/agents")).body;
  assert.equal(list.available, true);
  assert.ok(list.agents.includes("albert") && list.agents.includes("loop-worker"));
  const a = (await get("/api/agents/loop-worker/audit?customer=acme")).body;
  assert.equal(a.agent, "loop-worker");
  assert.equal(a.definition.found, true);
  assert.ok(a.definition.system_prompt.length > 0, "the definition's system prompt is shown");
  assert.ok(a.where.customers.every((c) => c.customer === "acme"), "the customer filter holds");
  assert.ok(a.requests_in.length > 0);
  assert.match(a.privacy, /not stored or shown/);
  const md = await fetch(base + "/api/agents/loop-worker/audit.md");
  assert.equal(md.status, 200);
  assert.match(md.headers.get("content-type"), /text\/markdown/);
  assert.match(md.headers.get("content-disposition"), /attachment/);
  assert.equal((await get("/api/agents/..%2Fetc/audit")).status, 400);
});

test("goals: read with the effective view, write behind the board guard, validation errors", async () => {
  const g = (await get("/api/customers/acme/projects/store/goals")).body;
  assert.equal(g.effective.delivery.base_branch, "develop");
  assert.ok(g.effective.delivery.protected_branches.includes("develop"), "pull requests only: the base branch is protected");
  const url = base + "/api/customers/acme/projects/store/goals";
  assert.equal((await fetch(url, { method: "POST", body: JSON.stringify({ goals: ["x"] }) })).status, 403);
  const bad = await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ delivery: { merge: "yolo" } }) });
  assert.equal(bad.status, 400);
  const ok = await (await fetch(url, { method: "POST", headers: { "X-Albert-Board": "1" }, body: JSON.stringify({ goals: [{ text: "Fast checkout", target: "300 ms" }], rules: [{ text: "Contract tests", check: true }], delivery: { merge: "human" } }) })).json();
  assert.equal(ok.effective.goals.at(-1).text, "Fast checkout");
  const setup = (await get("/api/setup")).body;
  assert.equal(setup.projects.find((p) => p.id === "store").effective_goals.delivery.merge, "human");
  assert.ok(setup.customers.find((c) => c.id === "acme").goals.rules.length >= 1);
  assert.equal((await get("/api/customers/..%2Fx/goals")).status, 400);
});

test("memory: overview with proposals, project preview, writes behind the board guard, secrets refused", async () => {
  const all = (await get("/api/memory")).body;
  assert.equal(all.available, true);
  assert.ok(all.proposals.length >= 1);
  const pm = (await get("/api/customers/acme/projects/store/memory")).body;
  assert.ok(pm.preview && pm.preview.tokens > 0);
  const url = base + "/api/customers/acme/projects/store/memory";
  const send = (body, guard = true) => fetch(url, { method: "POST", headers: guard ? { "X-Albert-Board": "1" } : {}, body: JSON.stringify(body) });
  assert.equal((await send({ action: "add", kind: "command", text: "x" }, false)).status, 403);
  const added = await (await send({ action: "add", kind: "command", text: "Lint with npm run lint." })).json();
  assert.equal(added.result.status, "active");
  const secret = await send({ action: "add", kind: "command", text: "push with " + "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8" });
  assert.equal(secret.status, 400);
  assert.match((await secret.json()).error, /never stores credentials/);
  const proposal = all.proposals.find((p) => p.customer === "acme" && p.project === "store");
  if (proposal) {
    const kept = await (await send({ action: "keep", id: proposal.entry.id })).json();
    assert.equal(kept.result.status, "active");
  }
  assert.equal((await send({ action: "forget", id: "M-999" })).status, 404);
  assert.equal((await send({ action: "fly" })).status, 400);
});

test("wiki: settings behind the board guard and validated, published pages in setup, retry needs pages", async () => {
  const url = "/api/customers/acme/projects/store/integrations/wiki";
  assert.equal((await postJson(url, { doc_id: "abc" }, {})).status, 403);
  assert.equal((await postJson(url, { doc_id: "../../x" })).status, 400);
  const ok = await postJson(url, { enabled: true, workspace_id: "9012345", doc_id: "8cnq4-1180", token: "pk_should_be_ignored" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.integrations.wiki.doc_id, "8cnq4-1180");
  assert.ok(!JSON.stringify(ok.body).includes("pk_should_be_ignored"), "tokens never go into the workspace");
  const store = (await get("/api/setup")).body.projects.find((p) => p.customer === "acme" && p.id === "store");
  assert.ok(store.wiki_pages.length >= 3);
  assert.ok(store.wiki_pages.every((p) => /^https:\/\/app\.clickup\.com\//.test(p.url) && !("copy" in p)));
  const doc = (await get("/api/customers/acme/projects/store/board")).body.board.cards.find((c) => c.role === "documenter" && c.column === "done");
  assert.ok(doc, "demo has a done documenter card");
  // The demo run folder holds no pages, so there is nothing to publish again.
  const retry = await postJson("/api/customers/acme/projects/store/wiki/retry", { card: doc.id });
  assert.equal(retry.status, 400);
  assert.match(retry.body.error, /no wiki pages to publish/);
});

test("models: settings behind the guard, local addresses only, usage for the COSTS view", async () => {
  const m = (await get("/api/models")).body;
  assert.equal(m.available, true);
  assert.equal(m.settings.ollama.enabled, true);
  assert.deepEqual(m.jobs.map((j) => [j.id, j.route]), [["curator", "ollama"], ["playbooks", "ollama"], ["product-owner", "claude"]]);
  assert.ok(m.usage.totals.local.calls > 0);
  assert.equal(m.status.ok, true);
  assert.equal((await postJson("/api/models", { fallback: "wait" }, {})).status, 403);
  const pub = await postJson("/api/models", { ollama: { url: "https://ollama.example.com" } });
  assert.equal(pub.status, 400);
  assert.match(pub.body.error, /local network/);
  const ok = await postJson("/api/models", { jobs: { "product-owner": { provider: "ollama", model: "llama3.1:8b" } }, fallback: "wait" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.settings.jobs["product-owner"].model, "llama3.1:8b");
  assert.equal(ok.body.settings.fallback, "wait");
  // the connection test never reaches a public address
  const t = await postJson("/api/models/test", { url: "http://8.8.8.8:11434" });
  assert.equal(t.status, 200);
  assert.equal(t.body.ok, false);
  assert.match(t.body.error, /not allowed/);
  assert.equal((await postJson("/api/models/test", { url: "http://127.0.0.1:1" }, {})).status, 403);
  assert.ok((await get("/api/costs?days=30")).body.background.totals.local.calls > 0);
});

test("playbooks: proposals for HOME, keep with edits, run into the board, starters and publish", async () => {
  const all = (await get("/api/playbooks")).body;
  assert.equal(all.available, true);
  assert.equal(all.proposals.length, 1);
  const prop = all.proposals[0].playbook;
  assert.equal(prop.status, "proposed");
  assert.equal(prop.evidence.cards.length, 3);
  const store = all.projects.find((p) => p.customer === "acme" && p.id === "store");
  const flaky = store.playbooks.find((p) => p.starter === "flaky-tests");
  assert.match(flaky.page.url, /^https:\/\/app\.clickup\.com\//);
  assert.match(store.wiki.index_url, /9pbidx$/);

  const url = "/api/customers/acme/projects/store/playbooks";
  assert.equal((await postJson(url, { action: "keep", id: prop.id }, {})).status, 403);
  assert.equal((await postJson(url, { action: "run", id: prop.id, vars: { category: "hats" } })).status, 400, "a proposal cannot run");
  const kept = await postJson(url, { action: "keep", id: prop.id, playbook: { name: "Size guide per category" } });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.result.status, "active");
  assert.equal(kept.body.result.name, "Size guide per category");

  assert.equal((await postJson(url, { action: "run", id: prop.id })).status, 400, "category is required");
  const ran = await postJson(url, { action: "run", id: prop.id, vars: { category: "hats" }, column: "in_progress" });
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.result.column, "backlog", "people add to backlog or ready only");
  assert.equal(ran.body.result.title, "Size guide for hats");
  const card = (await get("/api/customers/acme/projects/store/board")).body.board.cards.find((c) => c.id === ran.body.result.id);
  assert.equal(card.playbook, prop.id);

  const st = await postJson(url, { action: "starter", starter: "coverage" });
  assert.equal(st.status, 200);
  assert.equal(st.body.result.status, "active");
  assert.equal((await postJson(url, { action: "starter", starter: "coverage" })).status, 400);
  const added = await postJson(url, { action: "add", playbook: { name: "Bump a dependency", role: "worker", title: "Bump {{pkg}}", goal: "Update {{pkg}} and fix what breaks.", variables: [{ name: "pkg", required: true }] } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.result.source, "you");
  assert.equal((await postJson(url, { action: "add", playbook: { name: "Leaky", role: "worker", title: "t", goal: "use ghp_abcdefghijklmnopqrstuvwxyz0123456789" } })).status, 400);
  assert.equal((await postJson(url, { action: "archive", id: "PB-999" })).status, 404);
  assert.equal((await postJson(url, { action: "fly" })).status, 400);
  const pubAgain = await postJson(url, { action: "publish" });
  assert.equal(pubAgain.status, 200);
  assert.equal(pubAgain.body.wiki.sync, null);
});

