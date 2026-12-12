// The documenter's wiki: checking a run's pages, publishing them to ClickUp Docs (create, update,
// re-create after a delete, screenshots uploaded or replaced by a note), retries that give up,
// and what the card and run record afterwards. ClickUp is a local fake server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const S = await import(new URL("_store.mjs", RUNTIME).href);
const K = await import(new URL("_wiki.mjs", RUNTIME).href);

function setup() {
  W.addCustomer("acme", { name: "Acme" });
  W.addProject("acme", "store", { path: "shop" });
}

function writeDocs(runId, pages, files = {}) {
  const d = join(S.runDir(runId), "docs");
  mkdirSync(join(d, "img"), { recursive: true });
  for (const [rel, body] of Object.entries(files)) writeFileSync(join(d, rel), body);
  writeFileSync(join(d, "manifest.json"), JSON.stringify({ version: 1, pages }));
  return d;
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const walkthrough = { slug: "checkout-walkthrough", kind: "walkthrough", title: "Checking out", summary: "Guest checkout", file: "checkout-walkthrough.md", images: ["img/checkout-walkthrough-1.png"] };
const walkFiles = {
  "checkout-walkthrough.md": "# Checking out\n\n1. Press **Checkout**.\n\n![The cart](img/checkout-walkthrough-1.png)\n",
  "img/checkout-walkthrough-1.png": PNG,
};

/** A fake ClickUp: records calls; `fail` maps "METHOD path-substring" to an HTTP status. */
async function fakeClickUp() {
  const calls = [];
  const fail = new Map();
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, type: (req.headers["content-type"] || "").split(";")[0], auth: req.headers.authorization, body });
      res.setHeader("content-type", "application/json");
      for (const [k, status] of fail) {
        const [m, part] = k.split(" ");
        if (m === req.method && req.url.includes(part)) {
          res.statusCode = status;
          return res.end(JSON.stringify({ err: "nope" }));
        }
      }
      if (req.url.includes("/attachment")) return res.end(JSON.stringify({ id: "a1", url: "https://t.example/a1.png" }));
      res.end(JSON.stringify({ id: `p${++n}` }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const config = { api: `http://127.0.0.1:${srv.address().port}`, app: "https://app.clickup.com", token: "pk_test" };
  return { calls, fail, config, close: () => new Promise((r) => srv.close(r)) };
}

function doneCard(runId, title = "Docs for checkout") {
  const card = W.addCard("acme", "store", { title, role: "documenter", column: "ready" });
  W.updateBoard("acme", "store", (b) => {
    const c = b.cards.find((x) => x.id === card.id);
    c.run_ids = [runId];
    c.column = "done";
  });
  return W.getCard("acme", "store", card.id);
}

test("check: a good run passes; bad slugs, kinds, paths, missing images and secrets fail", () => {
  const sb = sandbox();
  try {
    writeDocs("run-ok", [walkthrough], walkFiles);
    const ok = K.checkRun("run-ok");
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
    assert.deepEqual(ok.pages.map((p) => p.slug), ["checkout-walkthrough"]);

    assert.match(K.checkRun("run-none").errors[0], /no docs\/manifest.json/);

    const token = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    writeDocs("run-bad", [
      { slug: "Bad Slug", kind: "walkthrough", title: "x", file: "Bad Slug.md" },
      { slug: "faq", kind: "poem", title: "FAQ", file: "faq.md" },
      { slug: "esc", kind: "feature", title: "Escape", file: "esc.md", images: ["../../etc/passwd.png"] },
      { slug: "leak", kind: "feature", title: "Leak", file: "leak.md" },
      { slug: "ghost", kind: "feature", title: "Ghost", file: "ghost.md" },
    ], {
      "faq.md": "# FAQ\n",
      "esc.md": "# Escape\n\n![x](img/unlisted.png)\n",
      "leak.md": `# Leak\n\nUse token ${token} to sign in.\n`,
    });
    const bad = K.checkRun("run-bad");
    assert.equal(bad.ok, false);
    const all = bad.errors.join("\n");
    assert.match(all, /slug must be lowercase/);
    assert.match(all, /kind must be one of/);
    assert.match(all, /passwd.png must be a png, jpg or webp under img/);
    assert.match(all, /img\/unlisted.png, which is not in its images list/);
    assert.match(all, /looks like it contains a secret/);
    assert.match(all, /ghost.md is missing/);
    assert.ok(!all.includes(token), "the secret value is never echoed");
  } finally {
    sb.restore();
  }
});

test("publish: section pages, screenshot upload, page created, then updated in place", async () => {
  const sb = sandbox();
  const cu = await fakeClickUp();
  try {
    setup();
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1", assets_task_id: "t99" });
    writeDocs("run-d1", [walkthrough], walkFiles);
    const card = doneCard("run-d1");
    assert.equal(K.pendingPublishes().length, 1);

    const res = await K.publishDue({ config: cu.config });
    assert.equal(res.length, 1);
    assert.equal(res[0].ok, true, res[0].error);
    const seq = cu.calls.map((c) => `${c.method} ${c.url.replace(/\?.*/, "")}`);
    assert.deepEqual(seq, [
      "POST /api/v3/workspaces/9001/docs/abc-1/pages",
      "POST /api/v2/task/t99/attachment",
      "POST /api/v3/workspaces/9001/docs/abc-1/pages",
    ]);
    assert.ok(cu.calls.every((c) => c.auth === "pk_test"));
    assert.equal(cu.calls[1].type, "multipart/form-data");
    const page = JSON.parse(cu.calls[2].body);
    assert.equal(page.name, "Checking out");
    assert.equal(page.parent_page_id, "p1", "under the Walkthroughs section");
    assert.equal(page.content_format, "text/md");
    assert.match(page.content, /!\[The cart\]\(https:\/\/t\.example\/a1\.png\)/);
    assert.equal(JSON.parse(cu.calls[0].body).name, K.SECTION_TITLES.walkthrough);

    const pages = K.listPages("acme", "store");
    assert.equal(pages.length, 1);
    assert.equal(pages[0].url, "https://app.clickup.com/9001/v/dc/abc-1/p2");
    assert.ok(pages[0].copy && existsSync(pages[0].copy), "a local copy for the next documenter run");
    const note = W.getCard("acme", "store", card.id).notes.at(-1).text;
    assert.match(note, /^Published to the wiki:\nNew: Checking out https:\/\/app\.clickup\.com\/9001\/v\/dc\/abc-1\/p2/);
    const events = S.readRunEvents ? S.readRunEvents("run-d1") : readFileSync(join(S.runDir("run-d1"), "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.type === "docs.published"));

    // Nothing left to do until a new run writes pages.
    assert.deepEqual(await K.publishDue({ config: cu.config }), []);

    // A second documenter run on the same slug updates the page; the screenshot is cached by hash.
    writeDocs("run-d2", [walkthrough], { ...walkFiles, "checkout-walkthrough.md": walkFiles["checkout-walkthrough.md"] + "\n2. Pay.\n" });
    doneCard("run-d2", "Refresh checkout docs");
    cu.calls.length = 0;
    const res2 = await K.publishDue({ config: cu.config });
    assert.equal(res2[0].ok, true, res2[0].error);
    assert.deepEqual(cu.calls.map((c) => `${c.method} ${c.url}`), ["PUT /api/v3/workspaces/9001/docs/abc-1/pages/p2"]);
    assert.equal(JSON.parse(cu.calls[0].body).content_edit_mode, "replace");
    assert.equal(res2[0].pages[0].action, "updated");
  } finally {
    await cu.close();
    sb.restore();
  }
});

test("publish: a page deleted in ClickUp is created again; no assets task means a note instead of the image", async () => {
  const sb = sandbox();
  const cu = await fakeClickUp();
  try {
    setup();
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1" });
    writeDocs("run-e1", [walkthrough], walkFiles);
    doneCard("run-e1");
    const r1 = await K.publishDue({ config: cu.config });
    assert.equal(r1[0].ok, true, r1[0].error);
    assert.ok(!cu.calls.some((c) => c.url.includes("/attachment")));
    const body = JSON.parse(cu.calls.at(-1).body);
    assert.match(body.content, /Screenshot: The cart \(not uploaded/);

    writeDocs("run-e2", [walkthrough], walkFiles);
    doneCard("run-e2", "Again");
    cu.fail.set("PUT /pages/p2", 404);
    cu.calls.length = 0;
    const r2 = await K.publishDue({ config: cu.config });
    assert.equal(r2[0].ok, true, r2[0].error);
    assert.deepEqual(cu.calls.map((c) => c.method), ["PUT", "POST"]);
    assert.equal(r2[0].pages[0].action, "created");
    assert.equal(K.listPages("acme", "store")[0].page_id, "p3");
  } finally {
    await cu.close();
    sb.restore();
  }
});

test("publish failures: retried 10 minutes apart, give up after three, PUBLISH AGAIN resets", async () => {
  const sb = sandbox();
  const cu = await fakeClickUp();
  try {
    setup();
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1" });
    writeDocs("run-f1", [walkthrough], walkFiles);
    const card = doneCard("run-f1");
    cu.fail.set("POST /pages", 500);
    let now = Date.now();
    const r1 = await K.publishDue({ config: cu.config, now });
    assert.equal(r1[0].ok, false);
    assert.match(r1[0].error, /HTTP 500/);
    assert.equal(K.pendingPublishes(now + 60_000).length, 0, "waits before the next try");
    for (let i = 0; i < 2; i++) {
      now += 11 * 60_000;
      assert.equal((await K.publishDue({ config: cu.config, now }))[0].ok, false);
    }
    now += 11 * 60_000;
    assert.equal(K.pendingPublishes(now).length, 0, "gave up after three tries");
    const last = W.readIntegrations("acme", "store").last_publish;
    assert.equal(last.ok, false);
    assert.equal(last.gave_up, true);
    assert.match(W.getCard("acme", "store", card.id).notes.at(-1).text, /Could not publish to the wiki after 3 tries/);

    cu.fail.clear();
    K.retryPublish("acme", "store", card.id);
    const ok = await K.publishDue({ config: cu.config, now });
    assert.equal(ok[0].ok, true, ok[0].error);
    assert.equal(W.readIntegrations("acme", "store").last_publish.ok, true);
  } finally {
    await cu.close();
    sb.restore();
  }
});

test("publish refuses without settings, a token, or pages that pass the check", async () => {
  const sb = sandbox();
  try {
    setup();
    writeDocs("run-g1", [walkthrough], walkFiles);
    const card = doneCard("run-g1");
    const cfg = { api: "http://127.0.0.1:9", app: "https://app.clickup.com", token: "pk" };
    await assert.rejects(K.publishRun("acme", "store", card, "run-g1", { config: cfg }), /not turned on/);
    W.setIntegration("acme", "store", "wiki", { enabled: true });
    await assert.rejects(K.publishRun("acme", "store", card, "run-g1", { config: cfg }), /workspace id and Doc id/);
    W.setIntegration("acme", "store", "wiki", { enabled: true, workspace_id: "9001", doc_id: "abc-1" });
    await assert.rejects(K.publishRun("acme", "store", card, "run-g1", { config: { ...cfg, token: "" } }), /CLICKUP_TOKEN/);
    writeFileSync(join(S.runDir("run-g1"), "docs", "checkout-walkthrough.md"), "");
    await assert.rejects(K.publishRun("acme", "store", card, "run-g1", { config: cfg }), /do not pass the check/);
    assert.throws(() => W.setIntegration("acme", "store", "wiki", { doc_id: "../x" }), /doc_id/);
  } finally {
    sb.restore();
  }
});
