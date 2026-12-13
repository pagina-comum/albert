#!/usr/bin/env node
// _llm.mjs - sends Amalia's small background jobs to a local model (Ollama) or to Claude.
//
// Jobs (see MODEL_JOBS in _workspace.mjs): the memory curator, the playbook drafter and,
// if you choose, the Product Owner. Each job's routing lives in <workspace>/models.json and is
// edited in CONFIG > MODELS. Code work in runs never comes here: it always runs on Claude.
//
// routed(job, claudeRun) wraps a job's existing Claude call. With the job routed to Ollama
// and Ollama turned on, it asks Ollama instead and answers in the same shape as
// `claude -p --output-format json`, so the job's own parsing does not change. When Ollama
// cannot be reached, the job falls back to Claude (the default) or waits (fallback "wait"),
// and Ollama is not asked again for five minutes.
//
// Usage: every call, local or Claude, is one line in <store>/_jobs-usage.jsonl { at, job,
// provider, model, customer, project, input_tokens, output_tokens, cost_usd }, which the COSTS
// view reads. Local calls cost nothing; the view also says what they would have cost on Haiku.
//
// Privacy: the address must be on this machine or the local network (ollamaHostAllowed), so
// prompts with project details never leave it. No API key is involved.
//
// CLI:  node _llm.mjs status            settings, reachability and installed models
//       node _llm.mjs test [job]        one tiny JSON request through the job's route

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as W from "./_workspace.mjs";
import { readJsonOr, storeRoot, writeJsonAtomic } from "./_store.mjs";

const DOWN_MS = 5 * 60 * 1000;
const usageFile = () => join(storeRoot(), "_jobs-usage.jsonl");
const statusFile = () => join(storeRoot(), "_ollama.json");
let downUntil = 0;

/** Forget that Ollama was down (tests, and SAVE in the console via a fresh process). */
export function resetOllamaState() {
  downUntil = 0;
}

/** Where a job goes now: { provider, model, url, settings }. */
export function routeFor(job, settings = W.readModelSettings()) {
  const j = settings.jobs[job] || { provider: "claude" };
  if (j.provider === "ollama" && settings.ollama.enabled) {
    return { provider: "ollama", model: j.model || settings.ollama.model, url: settings.ollama.url, settings };
  }
  return { provider: "claude", model: null, url: null, settings };
}

async function withTimeout(fetchImpl, url, init, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetchImpl(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Installed models: { ok, models: [{ name, size }], error }. Records the result for HOME. */
export async function listOllamaModels(url, { fetchImpl = globalThis.fetch, timeoutMs = 5000, record = true } = {}) {
  let out;
  if (!W.ollamaHostAllowed(url)) out = { ok: false, models: [], error: "address not allowed: use this machine or your local network" };
  else {
    try {
      const res = await withTimeout(fetchImpl, `${String(url).replace(/\/+$/, "")}/api/tags`, {}, timeoutMs);
      if (!res.ok) out = { ok: false, models: [], error: `Ollama answered HTTP ${res.status}` };
      else {
        const body = await res.json();
        out = { ok: true, models: (body.models || []).map((m) => ({ name: String(m.name || m.model || ""), size: Number(m.size) || null })).filter((m) => m.name) };
      }
    } catch (e) {
      out = { ok: false, models: [], error: e.name === "AbortError" ? "no answer within 5 seconds" : `cannot reach Ollama: ${e.cause?.code || e.message}` };
    }
  }
  if (record) {
    try {
      writeJsonAtomic(statusFile(), { at: new Date().toISOString(), url, ...out });
    } catch {
      // the store may not exist yet
    }
  }
  return out;
}

/** Last reachability check: { at, url, ok, models, error } or null. */
export function ollamaStatus() {
  return readJsonOr(statusFile(), null);
}

/**
 * One chat request in JSON mode. Returns { ok, text, usage, error, unreachable }.
 * The system note tells the model it cannot read files, since prompts written for Claude say
 * it may read the repository.
 */
export async function askOllama({ url, model, prompt, numCtx = 8192, timeoutMs = 180000, fetchImpl = globalThis.fetch }) {
  if (!W.ollamaHostAllowed(url)) return { ok: false, unreachable: true, error: "Ollama address not allowed" };
  const body = {
    model,
    stream: false,
    format: "json",
    options: { temperature: 0, num_ctx: numCtx },
    messages: [
      { role: "system", content: "You run inside a software team's tools. You cannot read files, browse or run commands: answer only from the text you are given. Reply with one JSON object exactly as asked, nothing else." },
      { role: "user", content: prompt },
    ],
  };
  let res;
  try {
    res = await withTimeout(fetchImpl, `${String(url).replace(/\/+$/, "")}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, timeoutMs);
  } catch (e) {
    return { ok: false, unreachable: true, error: e.name === "AbortError" ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : `cannot reach Ollama: ${e.cause?.code || e.message}` };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // not JSON: reported below
  }
  if (!res.ok) {
    const msg = data?.error ? String(data.error).slice(0, 200) : `HTTP ${res.status}`;
    // a missing model is a setting to fix, not an outage
    return { ok: false, unreachable: res.status >= 500 && !/not found/i.test(msg), error: /not found/i.test(msg) ? `model ${model} is not installed in Ollama (ollama pull ${model})` : `Ollama: ${msg}` };
  }
  const text = String(data?.message?.content ?? "");
  if (!text.trim()) return { ok: false, error: "Ollama returned an empty answer" };
  return { ok: true, text, usage: { input_tokens: Number(data.prompt_eval_count) || 0, output_tokens: Number(data.eval_count) || 0 } };
}

function claudeUsage(stdout) {
  try {
    const o = JSON.parse(stdout);
    return {
      usage: o?.usage ? { input_tokens: o.usage.input_tokens || 0, output_tokens: o.usage.output_tokens || 0 } : null,
      cost_usd: Number.isFinite(o?.total_cost_usd) ? o.total_cost_usd : null,
    };
  } catch {
    return { usage: null, cost_usd: null };
  }
}

export function recordUsage(entry) {
  try {
    appendFileSync(usageFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    // usage is best effort; the job's result is what matters
  }
}

/** Background job usage over the last `days`, by job and provider, for the COSTS view. */
export function jobUsage({ days = 30, now = Date.now(), haikuRate = null } = {}) {
  let lines = [];
  try {
    lines = readFileSync(usageFile(), "utf8").split("\n").filter(Boolean);
  } catch {
    // no jobs yet
  }
  const since = now - days * 86400000;
  const by = {};
  const totals = { local: { calls: 0, tokens: 0 }, claude: { calls: 0, tokens: 0, cost: 0 }, saved_usd: 0 };
  for (const l of lines) {
    let e;
    try {
      e = JSON.parse(l);
    } catch {
      continue;
    }
    if (Date.parse(e.at) < since) continue;
    const tokens = (e.input_tokens || 0) + (e.output_tokens || 0);
    const k = `${e.job}|${e.provider}`;
    const row = (by[k] ||= { job: e.job, provider: e.provider, calls: 0, tokens: 0, cost: 0, failed: 0, models: {} });
    row.calls += 1;
    row.tokens += tokens;
    row.cost = Math.round((row.cost + (e.cost_usd || 0)) * 10000) / 10000;
    if (e.ok === false) row.failed += 1;
    if (e.model) row.models[e.model] = (row.models[e.model] || 0) + 1;
    if (e.provider === "ollama") {
      totals.local.calls += 1;
      totals.local.tokens += tokens;
    } else {
      totals.claude.calls += 1;
      totals.claude.tokens += tokens;
      totals.claude.cost += e.cost_usd || 0;
    }
  }
  if (haikuRate) totals.saved_usd = Math.round((totals.local.tokens / 1e6) * haikuRate * 100) / 100;
  totals.claude.cost = Math.round(totals.claude.cost * 100) / 100;
  return { days, rows: Object.values(by).sort((a, b) => b.calls - a.calls), totals };
}

/**
 * Wraps a job's Claude call. claudeRun({ prompt, cwd, config, ... }) resolves
 * { code, stdout, stderr }; the wrapper resolves the same plus { provider, model, deferred }.
 * Pass customer and project in the arguments to have usage recorded against them.
 */
export function routed(job, claudeRun, { fetchImpl = globalThis.fetch, now = () => Date.now(), settings = null } = {}) {
  return async (args) => {
    const route = routeFor(job, settings || W.readModelSettings());
    const meta = { job, customer: args.customer || null, project: args.project || null };
    if (route.provider === "ollama") {
      const s = route.settings;
      if (now() >= downUntil) {
        const got = await askOllama({ url: route.url, model: route.model, prompt: args.prompt, numCtx: s.ollama.num_ctx, timeoutMs: s.ollama.timeout_s * 1000, fetchImpl });
        recordUsage({ ...meta, provider: "ollama", model: route.model, ok: got.ok, input_tokens: got.usage?.input_tokens || 0, output_tokens: got.usage?.output_tokens || 0, cost_usd: 0, error: got.ok ? undefined : got.error });
        if (got.ok) {
          downUntil = 0;
          return { code: 0, stdout: JSON.stringify({ type: "result", result: got.text, is_error: false, usage: got.usage, total_cost_usd: 0 }), stderr: "", provider: "ollama", model: route.model };
        }
        if (!got.unreachable) return { code: 1, stdout: "", stderr: got.error, provider: "ollama", model: route.model };
        downUntil = now() + DOWN_MS;
        try {
          writeJsonAtomic(statusFile(), { at: new Date(now()).toISOString(), url: route.url, ok: false, models: [], error: got.error });
        } catch {
          // best effort
        }
      }
      if (s.fallback === "wait") return { code: 75, stdout: "", stderr: "the local model cannot be reached; waiting for it", provider: "ollama", model: route.model, deferred: true };
    }
    const res = await claudeRun(args);
    const u = claudeUsage(res.stdout);
    recordUsage({ ...meta, provider: "claude", model: args.config?.model || args.config?.poModel || null, ok: res.code === 0, input_tokens: u.usage?.input_tokens || 0, output_tokens: u.usage?.output_tokens || 0, cost_usd: u.cost_usd || 0 });
    return { ...res, provider: "claude", model: null, fell_back: route.provider === "ollama" };
  };
}

async function main(argv) {
  const [cmd, job] = argv;
  const s = W.readModelSettings();
  if (cmd === "status") {
    const check = s.ollama.enabled || argv.includes("--check") ? await listOllamaModels(s.ollama.url) : null;
    process.stdout.write(JSON.stringify({ settings: s, routes: Object.fromEntries(W.MODEL_JOBS.map((j) => [j, routeFor(j, s).provider])), ollama: check || ollamaStatus() }, null, 2) + "\n");
    return;
  }
  if (cmd === "test") {
    const j = job || "curator";
    const r = routeFor(j, s);
    if (r.provider !== "ollama") {
      process.stdout.write(`${j} runs on Claude; turn Ollama on and route ${j} to it in CONFIG > MODELS first\n`);
      return;
    }
    const got = await askOllama({ url: r.url, model: r.model, prompt: 'Answer with {"ok": true, "model": "<your name>"}.', numCtx: 2048, timeoutMs: s.ollama.timeout_s * 1000 });
    process.stdout.write(JSON.stringify({ job: j, model: r.model, ...got }, null, 2) + "\n");
    process.exitCode = got.ok ? 0 : 1;
    return;
  }
  process.stderr.write("usage: node _llm.mjs status [--check] | test [job]\n");
  process.exitCode = 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  });
}
