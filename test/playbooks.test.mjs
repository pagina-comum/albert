// Playbooks: validation and secret refusal, starters and their schedules, running one into a
// card, spotting repeated requests and drafting a proposal (local model, Claude, or a plain
// draft when the answer is unusable), and publishing playbooks plus the model routing to
// ClickUp Docs with retries. Ollama and ClickUp are local fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const P = await import(new URL("_playbooks.mjs", RUNTIME).href);
const K = await import(new URL("_wiki.mjs", RUNTIME).href);
const L = await import(new URL("_llm.mjs", RUNTIME).href);

function setup() {
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "store", { path: "shop" });
}

function doneCards(titles, role = "worker") {
  return titles.map((t) => {
    const c = W.addCard("acme", "store", { title: t, goal: `${t} from the catalogue API`, role, column: "ready" });
    for (const to of ["in_progress", "review", "done"]) W.moveCard("acme", "store", c.id, to, { by: "dispatcher" });
    return c.id;
  });
}

const sizeGuides = ["Size guide for shoes", "Size guides for jackets", "Size guide for the shirts"];

const draftJson = {
  name: "Product page size guide",
  description: "Add a size guide table to a product page.",
  role: "worker",
  title: "Size guide for {{category}}",
  goal: "Add a size guide to every product page in {{category}}.",
  success_criteria: "Every {{category}} page shows the size table.",
  labels: ["catalogue"],
  variables: [{ name: "category", label: "Which category", required: true }],
};

test("playbook: validation, secrets, duplicates and status changes", () => {
  const sb = sandbox();
  try {
    setup();
    const base = { name: "Release notes", role: "worker", title: "Notes for {{version}}", goal: "Write notes for {{version}}", variables: [{ name: "version", required: true }] };
    assert.throws(() => W.addPlaybook("acme", "store", { ...base, variables: [] }), /\{\{version\}\} is used but not a variable/);
    assert.throws(() => W.addPlaybook("acme", "store", { ...base, role: "wizard" }), /role/);
    assert.throws(() => W.addPlaybook("acme", "store", { ...base, goal: "" }), /goal/);
    assert.throws(() => W.addPlaybook("acme", "store", { ...base, goal: "Use token ghp_abcdefghijklmnopqrstuvwxyz0123456789 for {{version}}" }), /credential|secret/i);
    assert.throws(() => W.addPlaybook("acme", "store", { ...base, schedule: { cron: "every day", enabled: true } }), /cron|schedule/i);

    const pb = W.addPlaybook("acme", "store", base, { status: "proposed", source: "self", evidence: { cards: ["C-1"] } });
    assert.equal(pb.id, "PB-1");
    assert.equal(pb.status, "proposed");
    assert.throws(() => W.addPlaybook("acme", "store", base), /already/);
    assert.throws(() => W.runPlaybook("acme", "store", "PB-1"), /only an active playbook can run/);

    assert.equal(W.setPlaybookStatus("acme", "store", "PB-1", "keep").status, "active");
    assert.throws(() => W.setPlaybookStatus("acme", "store", "PB-1", "keep"), /not waiting for you/);
    assert.equal(W.setPlaybookStatus("acme", "store", "PB-1", "archive").status, "archived");
    assert.equal(W.setPlaybookStatus("acme", "store", "PB-1", "restore").status, "active");

    assert.throws(() => W.runPlaybook("acme", "store", "PB-1"), /needs a value/);
    assert.throws(() => W.runPlaybook("acme", "store", "PB-1", { vars: { version: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" } }), /credential|secret/i);
    const card = W.runPlaybook("acme", "store", "PB-1", { vars: { version: "2.4" }, by: "project-manager" });
    assert.equal(card.title, "Notes for 2.4");
    assert.equal(card.playbook, "PB-1");
    assert.equal(card.column, "backlog");
    assert.ok(card.labels.includes("playbook"));
    assert.match(card.goal, /From playbook PB-1 "Release notes"\./);
    assert.equal(card.history[0].by, "project-manager");
    const after = W.getPlaybook("acme", "store", "PB-1");
    assert.equal(after.runs, 1);
    assert.equal(after.last_card, card.id);
  } finally {
    sb.restore();
  }
});

test("starters: adopted active, schedule kept in schedules.json only while on and active", () => {
  const sb = sandbox();
  try {
    setup();
    assert.throws(() => W.adoptStarter("acme", "store", "deploy-prod"), /no starter/);
    const st = W.adoptStarter("acme", "store", "security-sweep");
    assert.equal(st.status, "active");
    assert.equal(st.source, "starter");
    assert.equal(W.readSchedules("acme", "store").schedules.filter((s) => s.playbook).length, 0, "starter schedules start off");

    W.updatePlaybook("acme", "store", st.id, { schedule: { cron: "53 1 * * 1", enabled: true } });
    let s = W.readSchedules("acme", "store").schedules.find((x) => x.playbook === st.id);
    assert.equal(s.id, "P-1");
    assert.equal(s.enabled, true);
    assert.equal(s.cron, "53 1 * * 1");
    assert.equal(s.card_template.playbook, st.id);

    W.setPlaybookStatus("acme", "store", st.id, "archive");
    s = W.readSchedules("acme", "store").schedules.find((x) => x.playbook === st.id);
    assert.equal(s.enabled, false, "an archived playbook's schedule is off");
    assert.throws(() => W.adoptStarter("acme", "store", "security-sweep"), /already/);
  } finally {
    sb.restore();
  }
});

test("repeats: similar done cards group by role; playbook and question cards do not count", () => {
  const sb = sandbox();
  try {
    setup();
    assert.ok(P.similarity(P.words("Size guide for shoes"), P.words("Size guides for jackets")) >= 0.5);
    doneCards(sizeGuides);
    doneCards(["Fix login timeout", "Add dark mode"]);
    doneCards(["Size guide for hats"], "designer");
    const groups = P.repeatGroups("acme", "store");
    assert.equal(groups.length, 1);
    assert.equal(groups[0].role, "worker");
    assert.deepEqual(groups[0].cards.map((c) => c.title).sort(), [...sizeGuides].sort());
    assert.equal(P.covered(groups[0], []), false);
    // a playbook with the same role and a similar name covers it, even before it is kept
    assert.equal(P.covered(groups[0], [{ status: "proposed", role: "worker", name: "Size guide", title: "Size guide for {{category}}" }]), true);
    assert.equal(P.covered(groups[0], [{ status: "proposed", role: "designer", name: "Size guide", title: "Size guide for {{category}}" }]), false);
    assert.equal(P.covered(groups[0], [{ status: "archived", role: "worker", name: "Size guide", title: "x", evidence: { cards: groups[0].cards.map((c) => c.id) } }]), false);
    // a window of 90 days: far in the future, nothing repeats
    assert.equal(P.repeatGroups("acme", "store", { now: Date.now() + 200 * 86400000 }).length, 0);
  } finally {
    sb.restore();
  }
});

test("drafter: the local model drafts a proposal once; it waits for you and can run when kept", async () => {
  const sb = sandbox();
  try {
    setup();
    L.resetOllamaState();
    W.setModelSettings({ ollama: { enabled: true, url: "http://127.0.0.1:11434" } });
    const ids = doneCards(sizeGuides);
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ message: { content: JSON.stringify(draftJson) }, prompt_eval_count: 800, eval_count: 100 }) };
    };
    let claudeCalls = 0;
    const desk = P.createPlaybookDesk({ config: { enabled: true }, fetchImpl, run: async () => (claudeCalls++, { code: 1, stdout: "", stderr: "unused" }) });
    assert.equal(desk.pending().length, 1);
    const r = await desk.tick({ force: true });
    assert.equal(claudeCalls, 0);
    assert.equal(r.proposed.status, "proposed");
    assert.equal(r.proposed.source, "self");
    assert.equal(r.proposed.name, "Product page size guide");
    assert.deepEqual([...r.proposed.evidence.cards].sort(), [...ids].sort());
    assert.match(r.proposed.evidence.drafted_by, /local model qwen2.5/);
    assert.match(seen[0].messages[1].content, /Size guide for shoes/);
    assert.equal(desk.pending().length, 0, "the group is covered now");
    assert.equal(await desk.tick({ force: true }), null);
    assert.equal(P.proposals().length, 1);

    W.setPlaybookStatus("acme", "store", r.proposed.id, "keep");
    const card = W.runPlaybook("acme", "store", r.proposed.id, { vars: { category: "hats" } });
    assert.equal(card.title, "Size guide for hats");
    // cards made from a playbook do not count as new repeats
    for (const to of ["ready", "in_progress", "review", "done"]) W.moveCard("acme", "store", card.id, to, { by: "dispatcher" });
    assert.equal(desk.pending().length, 0);
  } finally {
    L.resetOllamaState();
    sb.restore();
  }
});

test("drafter: an unusable answer still gives a plain draft; dismissed groups are not drafted again", async () => {
  const sb = sandbox();
  try {
    setup();
    doneCards(sizeGuides);
    const desk = P.createPlaybookDesk({ config: { enabled: true }, run: async () => ({ code: 0, stdout: JSON.stringify({ type: "result", result: "Sorry, I cannot help with that." }), stderr: "" }) });
    const r = await desk.tick({ force: true });
    assert.equal(r.proposed.evidence.drafted_by, "plain draft");
    assert.equal(r.proposed.role, "worker");
    assert.ok(r.proposed.goal.length > 0);
    W.setPlaybookStatus("acme", "store", r.proposed.id, "dismiss");
    assert.equal(desk.pending().length, 0, "a dismissed playbook still covers its group");
    assert.equal(P.createPlaybookDesk({ config: { enabled: false } }).tick({ force: true }) instanceof Promise, true);
    assert.equal(await P.createPlaybookDesk({ config: { enabled: false } }).tick({ force: true }), null);
  } finally {
    sb.restore();
  }
});

/** A fake ClickUp Docs API: records calls; `fail` maps "METHOD substring" to a status. */
async function fakeClickUp() {
  const calls = [];
  const fail = new Map();
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.setHeader("content-type", "application/json");
      for (const [k, status] of fail) {
        const [m, part] = k.split(" ");
        if (m === req.method && req.url.includes(part)) {
          res.statusCode = status;
          return res.end(JSON.stringify({ err: "nope" }));
        }
      }
      res.end(JSON.stringify({ id: `p${++n}` }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const config = { api: `http://127.0.0.1:${srv.address().port}`, app: "https://app.clickup.com", token: "pk_test" };
  return { calls, fail, config, close: () => new Promise((r) => srv.close(r)) };
}

test("publish: playbooks and the routing table go to ClickUp once, then only on change", async () => {
  const sb = sandbox();
  const cu = await fakeClickUp();
  try {
    setup();
    W.adoptStarter("acme", "store", "flaky-tests");
    W.addPlaybook("acme", "store", { name: "Waiting one", role: "worker", title: "t", goal: "g" }, { status: "proposed" });
    // not turned on: nothing is sent
    assert.deepEqual(await K.publishPlaybooksDue({ config: cu.config }), []);
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1" });

    const r = await K.publishPlaybooksDue({ config: cu.config });
    assert.equal(r[0].ok, true, r[0].error);
    const posts = cu.calls.filter((c) => c.method === "POST");
    assert.deepEqual(posts.map((c) => c.body.name), ["Playbooks", "Hunt flaky tests"], "section, then the active playbook; proposed ones stay private");
    assert.match(posts[1].body.content, /Run the project's test suite \{\{runs\}\} times/);
    const index = cu.calls.find((c) => c.method === "PUT");
    assert.match(index.body.content, /Hunt flaky tests/);
    assert.match(index.body.content, /Where Amalia's small jobs run/);
    assert.match(index.body.content, /curator/i);
    assert.equal(W.readWiki("acme", "store").playbooks["PB-1"].url, "https://app.clickup.com/9001/v/dc/abc-1/p2");

    const n = cu.calls.length;
    assert.deepEqual((await K.publishPlaybooksDue({ config: cu.config }))[0] ?? null, null);
    assert.equal(cu.calls.length, n, "nothing changed, nothing sent");

    // turning Ollama on changes the routing table: only the index is updated
    W.setModelSettings({ ollama: { enabled: true } });
    await K.publishPlaybooksDue({ config: cu.config });
    const sent = cu.calls.slice(n);
    assert.deepEqual(sent.map((c) => c.method), ["PUT"]);
    assert.match(sent[0].body.content, /local model/i);

    // a page deleted in ClickUp is created again
    W.updatePlaybook("acme", "store", "PB-1", { description: "Find and fix flaky tests." });
    cu.fail.set("PUT /p2", 404);
    const m = cu.calls.length;
    await K.publishPlaybooksDue({ config: cu.config });
    assert.ok(cu.calls.slice(m).some((c) => c.method === "POST" && c.body.name === "Hunt flaky tests"));
    assert.notEqual(W.readWiki("acme", "store").playbooks["PB-1"].page_id, "p2");
  } finally {
    await cu.close();
    sb.restore();
  }
});

test("publish: failures retry every ten minutes, give up after three, and PUBLISH AGAIN resets", async () => {
  const sb = sandbox();
  const cu = await fakeClickUp();
  try {
    setup();
    W.adoptStarter("acme", "store", "coverage");
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1" });
    cu.fail.set("POST /pages", 500);
    let t = Date.parse("2026-12-01T10:00:00Z");
    assert.equal((await K.publishPlaybooksDue({ config: cu.config, now: t }))[0].ok, false);
    assert.equal(W.readWiki("acme", "store").playbook_sync.attempts, 1);
    assert.deepEqual(await K.publishPlaybooksDue({ config: cu.config, now: t + 60000 }), [], "waits ten minutes");
    t += 11 * 60000;
    await K.publishPlaybooksDue({ config: cu.config, now: t });
    t += 11 * 60000;
    await K.publishPlaybooksDue({ config: cu.config, now: t });
    const sync = W.readWiki("acme", "store").playbook_sync;
    assert.equal(sync.attempts, 3);
    assert.equal(sync.gave_up, true);
    t += 60 * 60000;
    assert.deepEqual(await K.publishPlaybooksDue({ config: cu.config, now: t }), [], "gave up");

    cu.fail.clear();
    K.retryPlaybooks("acme", "store");
    assert.equal((await K.publishPlaybooksDue({ config: cu.config, now: t }))[0].ok, true);
    assert.equal(W.readWiki("acme", "store").playbook_sync.ok, true);
    // no token: nothing is attempted or recorded
    assert.deepEqual(await K.publishPlaybooksDue({ config: { ...cu.config, token: "" } }), []);
  } finally {
    await cu.close();
    sb.restore();
  }
});
