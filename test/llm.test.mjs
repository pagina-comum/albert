// Local models: which Ollama addresses are allowed, model settings, routing a background job to
// Ollama with the answer in Claude's shape, falling back to Claude or waiting when Ollama is
// down, and the usage ledger the COSTS view reads. Ollama is a fake fetch, never a real server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const W = await import(new URL("_workspace.mjs", RUNTIME).href);
const L = await import(new URL("_llm.mjs", RUNTIME).href);

/** A fake fetch for Ollama: `reply` decides each answer; every call is kept. */
function fakeOllama(reply) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const r = await reply(url, body);
    if (r instanceof Error) throw r;
    return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.json };
  };
  return { calls, fetchImpl };
}

const answer = (content, inTok = 50, outTok = 10) => ({ json: { message: { content }, prompt_eval_count: inTok, eval_count: outTok } });
const claudeOk = async () => ({ code: 0, stdout: JSON.stringify({ type: "result", result: '{"from":"claude"}', usage: { input_tokens: 100, output_tokens: 20 }, total_cost_usd: 0.002 }), stderr: "" });

test("addresses: only this machine and the local network", () => {
  for (const ok of ["http://127.0.0.1:11434", "http://localhost:11434", "http://host.docker.internal:11434", "http://ollama:11434", "http://10.0.0.5:11434", "http://192.168.1.20:11434", "http://172.20.0.3:11434", "http://gpu-box.local:11434", "http://[::1]:11434", "https://100.64.1.2"]) {
    assert.equal(W.ollamaHostAllowed(ok), true, ok);
  }
  for (const bad of ["https://ollama.example.com", "http://8.8.8.8:11434", "http://user:pw@localhost:11434", "ftp://localhost", "localhost:11434", "http://172.32.0.1", "", "http://169.254.169.254"]) {
    assert.equal(W.ollamaHostAllowed(bad), false, bad);
  }
});

test("settings: defaults, validation and per-job routes", () => {
  const sb = sandbox();
  try {
    const d = W.readModelSettings({});
    assert.equal(d.ollama.enabled, false);
    assert.equal(d.ollama.url, "http://127.0.0.1:11434");
    assert.equal(d.jobs.curator.provider, "ollama");
    assert.equal(d.jobs["product-owner"].provider, "claude");
    assert.equal(W.readModelSettings({ ALBERT_OLLAMA_URL: "http://ollama:11434" }).ollama.url, "http://ollama:11434");
    // Ollama off: every job stays on Claude, whatever its route says
    assert.equal(L.routeFor("curator").provider, "claude");

    assert.throws(() => W.setModelSettings({ ollama: { url: "https://api.example.com" } }), /local network/);
    assert.throws(() => W.setModelSettings({ ollama: { model: "rm -rf" } }), /model name/);
    assert.throws(() => W.setModelSettings({ jobs: { deploy: { provider: "ollama" } } }), /unknown job/);
    assert.throws(() => W.setModelSettings({ jobs: { curator: { provider: "openai" } } }), /ollama or claude/);
    assert.throws(() => W.setModelSettings({ fallback: "never" }), /claude or wait/);

    const s = W.setModelSettings({ ollama: { enabled: true, url: "http://ollama:11434/", num_ctx: 999999 }, jobs: { playbooks: { provider: "ollama", model: "llama3.1:8b" } } });
    assert.equal(s.ollama.url, "http://ollama:11434");
    assert.equal(s.ollama.num_ctx, 131072);
    assert.deepEqual(L.routeFor("playbooks", s), { provider: "ollama", model: "llama3.1:8b", url: "http://ollama:11434", settings: s });
    assert.equal(L.routeFor("curator", s).model, "qwen2.5:7b-instruct");
    assert.equal(L.routeFor("product-owner", s).provider, "claude");
  } finally {
    sb.restore();
  }
});

test("routed: a job on Ollama answers in Claude's shape and records free usage", async () => {
  const sb = sandbox();
  try {
    L.resetOllamaState();
    W.setModelSettings({ ollama: { enabled: true, url: "http://127.0.0.1:11434" } });
    const o = fakeOllama(() => answer('{"facts":[]}', 900, 120));
    let claudeCalls = 0;
    const ask = L.routed("curator", async () => (claudeCalls++, claudeOk()), { fetchImpl: o.fetchImpl });
    const res = await ask({ prompt: "Read this run", customer: "acme", project: "store" });
    assert.equal(claudeCalls, 0);
    assert.equal(res.provider, "ollama");
    assert.equal(res.code, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.result, '{"facts":[]}');
    assert.equal(out.total_cost_usd, 0);
    assert.equal(o.calls[0].url, "http://127.0.0.1:11434/api/chat");
    assert.equal(o.calls[0].body.format, "json");
    assert.equal(o.calls[0].body.stream, false);
    assert.equal(o.calls[0].body.messages[1].content, "Read this run");

    const u = L.jobUsage({ haikuRate: 1 });
    assert.deepEqual(u.totals.local, { calls: 1, tokens: 1020 });
    assert.equal(u.rows[0].job, "curator");
    assert.deepEqual(u.rows[0].models, { "qwen2.5:7b-instruct": 1 });
    assert.equal(u.totals.saved_usd, 0);
  } finally {
    sb.restore();
  }
});

test("routed: Ollama down falls back to Claude and is not asked again for five minutes", async () => {
  const sb = sandbox();
  try {
    L.resetOllamaState();
    W.setModelSettings({ ollama: { enabled: true, url: "http://127.0.0.1:11434" } });
    const err = new Error("fetch failed");
    err.cause = { code: "ECONNREFUSED" };
    const o = fakeOllama(() => err);
    let t = Date.parse("2026-12-01T10:00:00Z");
    let claudeCalls = 0;
    const ask = L.routed("curator", async () => (claudeCalls++, claudeOk()), { fetchImpl: o.fetchImpl, now: () => t });
    const r1 = await ask({ prompt: "x", customer: "acme", project: "store" });
    assert.equal(r1.provider, "claude");
    assert.equal(r1.fell_back, true);
    assert.equal(o.calls.length, 1);
    t += 60000;
    await ask({ prompt: "y" });
    assert.equal(o.calls.length, 1, "skipped while marked down");
    assert.equal(claudeCalls, 2);
    t += 5 * 60000;
    await ask({ prompt: "z" });
    assert.equal(o.calls.length, 2, "asked again after five minutes");
    assert.equal(L.ollamaStatus().ok, false);

    const u = L.jobUsage();
    const claudeRow = u.rows.find((r) => r.provider === "claude");
    assert.equal(claudeRow.calls, 3);
    assert.equal(u.totals.claude.cost, 0.01);
    assert.equal(u.rows.find((r) => r.provider === "ollama").failed, 2);
  } finally {
    L.resetOllamaState();
    sb.restore();
  }
});

test("routed: fallback wait defers the job; a missing model is an error, not an outage", async () => {
  const sb = sandbox();
  try {
    L.resetOllamaState();
    W.setModelSettings({ ollama: { enabled: true, url: "http://127.0.0.1:11434" }, fallback: "wait" });
    let claudeCalls = 0;
    const down = fakeOllama(() => new Error("fetch failed"));
    const r = await L.routed("curator", async () => (claudeCalls++, claudeOk()), { fetchImpl: down.fetchImpl })({ prompt: "x" });
    assert.equal(r.deferred, true);
    assert.equal(r.code, 75);
    assert.equal(claudeCalls, 0);

    L.resetOllamaState();
    const missing = fakeOllama(() => ({ status: 404, json: { error: 'model "qwen2.5:7b-instruct" not found, try pulling it first' } }));
    const r2 = await L.routed("curator", claudeOk, { fetchImpl: missing.fetchImpl })({ prompt: "x" });
    assert.equal(r2.code, 1);
    assert.match(r2.stderr, /ollama pull qwen2.5:7b-instruct/);
    // not marked down: the next call asks Ollama again
    await L.routed("curator", claudeOk, { fetchImpl: missing.fetchImpl })({ prompt: "x" });
    assert.equal(missing.calls.length, 2);
  } finally {
    L.resetOllamaState();
    sb.restore();
  }
});

test("models list: installed models are read and recorded; public addresses are never called", async () => {
  const sb = sandbox();
  try {
    const o = fakeOllama(() => ({ json: { models: [{ name: "qwen2.5:7b-instruct", size: 4700000000 }] } }));
    const got = await L.listOllamaModels("http://127.0.0.1:11434", { fetchImpl: o.fetchImpl });
    assert.equal(got.ok, true);
    assert.deepEqual(got.models.map((m) => m.name), ["qwen2.5:7b-instruct"]);
    assert.equal(L.ollamaStatus().models.length, 1);
    const bad = await L.listOllamaModels("https://ollama.example.com", { fetchImpl: o.fetchImpl });
    assert.equal(bad.ok, false);
    const ask = await L.askOllama({ url: "https://ollama.example.com", model: "m", prompt: "p", fetchImpl: o.fetchImpl });
    assert.equal(ask.ok, false);
    assert.equal(o.calls.length, 1);
  } finally {
    sb.restore();
  }
});
