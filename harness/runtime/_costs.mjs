#!/usr/bin/env node
// _costs.mjs - tokens and estimated cost per customer, project, run, model tier and day, read
// from the run store and the workspace. Zero dependencies; read-only except pricing defaults.
//
// Where the numbers come from:
//   tokens   each run's progress.json tokens_spent (what the controller counts against the
//            run's budget). If progress carries tokens_by_tier {haiku, sonnet, opus}, that
//            split is used as is; otherwise the run's tokens are split across tiers in
//            proportion to the models its tasks were planned on (tasks.json).
//   cost     tokens x a blended price per tier from pricing.json in the workspace (defaults
//            below). The blend says what share of a run's tokens are fresh input, cache
//            writes, cache reads and output; edit it to match what you see in your bills.
//            On a Claude subscription these are API-equivalent estimates, not an invoice.
//   days     a run's tokens are spread over the days it was active, in proportion to its
//            events on each day, so a weekly window counts work done that week.
//   owner    the customer/project the dispatcher wrote into the run (card.json), else a board
//            card that lists the run, else "unassigned".
//
// CLI:  node _costs.mjs report [--days 30]    JSON report (what the console's COSTS view shows)

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readJsonOr, storeRoot } from "./_store.mjs";
import * as W from "./_workspace.mjs";
import { jobUsage } from "./_llm.mjs";

export const TIERS = ["haiku", "sonnet", "opus"];

// List prices per million tokens for the current model in each tier (Claude API, first party,
// as of late 2026): Haiku 5.5, Sonnet 5.5, Opus 5.5. Cache writes are priced at 1.25x input
// (5 minute cache); cache reads as published per model.
export const DEFAULT_PRICING = {
  currency: "USD",
  as_of: "2026-11",
  note: "API list prices per million tokens; on a subscription these are estimates, not your bill.",
  tiers: {
    haiku: { input: 0.1, output: 0.5, cache_write: 0.125, cache_read: 0.01 },
    sonnet: { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 },
    opus: { input: 4, output: 20, cache_write: 5, cache_read: 0.2 },
  },
  // Share of a run's counted tokens in each billing class. Agent loops are input heavy and
  // re-read cached context constantly.
  blend: { input: 0.2, cache_write: 0.1, cache_read: 0.55, output: 0.15 },
  default_tier: "sonnet",
};

export function readPricing() {
  const p = readJsonOr(join(W.root(), "pricing.json"), {}) || {};
  const tiers = {};
  for (const t of TIERS) tiers[t] = { ...DEFAULT_PRICING.tiers[t], ...(p.tiers?.[t] || {}) };
  const blend = { ...DEFAULT_PRICING.blend, ...(p.blend || {}) };
  return { ...DEFAULT_PRICING, ...p, tiers, blend };
}

/** Dollars per million counted tokens for a tier under the blend. */
export function blendedRate(pricing, tier) {
  const t = pricing.tiers[tier] || pricing.tiers[pricing.default_tier];
  const b = pricing.blend;
  const total = (b.input + b.cache_write + b.cache_read + b.output) || 1;
  return (t.input * b.input + t.cache_write * b.cache_write + t.cache_read * b.cache_read + t.output * b.output) / total;
}

export function costOf(pricing, byTier) {
  let c = 0;
  for (const [tier, tokens] of Object.entries(byTier)) c += (tokens / 1e6) * blendedRate(pricing, tier);
  return c;
}

/** Splits a run's tokens over tiers: an explicit split wins, else the planned task models. */
export function tierSplit(progress, tasks, defaultTier = "sonnet") {
  const total = Number(progress?.tokens_spent) || 0;
  const explicit = progress?.tokens_by_tier;
  if (explicit && typeof explicit === "object") {
    const out = {};
    for (const t of TIERS) if (Number(explicit[t]) > 0) out[t] = Number(explicit[t]);
    if (Object.keys(out).length) return out;
  }
  const counts = {};
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const m = TIERS.includes(task?.model) ? task.model : null;
    if (m) counts[m] = (counts[m] || 0) + 1;
  }
  const n = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) return {};
  if (!n) return { [defaultTier]: total };
  const out = {};
  for (const [t, k] of Object.entries(counts)) out[t] = Math.round((total * k) / n);
  return out;
}

const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);

// Reading every events.jsonl each tick would be wasteful: cache per file by size and mtime.
const activityCache = new Map();
function activityDays(runDir) {
  const f = join(runDir, "events.jsonl");
  let st;
  try {
    st = statSync(f);
  } catch {
    return new Map();
  }
  const hit = activityCache.get(f);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.days;
  const days = new Map();
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /"ts":"([^"]+)"/.exec(line);
    const t = m ? Date.parse(m[1]) : NaN;
    if (Number.isFinite(t)) days.set(dayKey(t), (days.get(dayKey(t)) || 0) + 1);
  }
  activityCache.set(f, { size: st.size, mtime: st.mtimeMs, days });
  return days;
}

function runOwners() {
  const out = new Map();
  for (const p of W.loadWorkspace().projects) {
    for (const c of W.readBoard(p.customer, p.id).cards) {
      for (const id of [c.active_run_id, ...(c.run_ids || [])]) if (id) out.set(id, { customer: p.customer, project: p.id, card: c.id });
    }
  }
  return out;
}

function listRuns() {
  const root = storeRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith(".")).map((d) => d.name);
}

/** Every run with its owner, tokens per tier, cost and per-day share. */
export function runCosts({ pricing = readPricing() } = {}) {
  const owners = runOwners();
  const out = [];
  for (const id of listRuns()) {
    const dir = join(storeRoot(), id);
    const progress = readJsonOr(join(dir, "progress.json"), null);
    if (!progress) continue;
    const tasksDoc = readJsonOr(join(dir, "tasks.json"), null);
    const tasks = Array.isArray(tasksDoc) ? tasksDoc : tasksDoc?.tasks;
    const byTier = tierSplit(progress, tasks, pricing.default_tier);
    const tokens = Object.values(byTier).reduce((a, b) => a + b, 0);
    const card = readJsonOr(join(dir, "card.json"), null);
    const owner = card?.customer && card?.project ? { customer: card.customer, project: card.project, card: card.card?.id || null } : owners.get(id) || null;
    const days = activityDays(dir);
    const events = [...days.values()].reduce((a, b) => a + b, 0) || 1;
    const perDay = {};
    for (const [d, n] of days) perDay[d] = n / events;
    if (!days.size) perDay[dayKey(statSync(join(dir, "progress.json")).mtimeMs)] = 1;
    out.push({ run_id: id, status: progress.status || null, owner, tokens, by_tier: byTier, cost: costOf(pricing, byTier), per_day: perDay });
  }
  return out;
}

function windowShare(run, keys) {
  let s = 0;
  for (const k of keys) s += run.per_day[k] || 0;
  return s;
}

function lastDays(n, now) {
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(dayKey(now - i * 86400000));
  return keys;
}

/** Tokens and cost in the last seven days for a customer, optionally one project. */
export function weekSpend(cust, proj = null, { now = Date.now(), runs = null } = {}) {
  const keys = lastDays(7, now);
  let tokens = 0;
  let cost = 0;
  for (const r of runs || runCosts()) {
    if (r.owner?.customer !== cust || (proj && r.owner?.project !== proj)) continue;
    const share = windowShare(r, keys);
    tokens += r.tokens * share;
    cost += r.cost * share;
  }
  return { tokens: Math.round(tokens), cost };
}

/** Why the dispatcher may not start more work for this project right now, or null. */
export function spendBlock(cust, proj, { now = Date.now(), runs = null } = {}) {
  const customer = W.getCustomer(cust) || {};
  const roles = W.readRoles(cust, proj);
  if (customer.paused) return `customer paused${customer.paused_reason ? `: ${customer.paused_reason}` : ""}`;
  if (roles.paused) return `project paused${roles.paused_reason ? `: ${roles.paused_reason}` : ""}`;
  const all = runs || runCosts();
  const c = weekSpend(cust, null, { now, runs: all });
  if (customer.week_cost_budget && c.cost >= customer.week_cost_budget) return `customer weekly cost budget reached ($${c.cost.toFixed(2)} of $${customer.week_cost_budget})`;
  const p = weekSpend(cust, proj, { now, runs: all });
  if (roles.budget?.week_tokens && p.tokens >= roles.budget.week_tokens) return `project weekly token budget reached (${p.tokens} of ${roles.budget.week_tokens})`;
  if (roles.budget?.week_cost && p.cost >= roles.budget.week_cost) return `project weekly cost budget reached ($${p.cost.toFixed(2)} of $${roles.budget.week_cost})`;
  return null;
}

const round2 = (x) => Math.round(x * 100) / 100;

/** The COSTS view: totals, a daily series by customer, customers with projects, tiers, top runs. */
export function costReport({ days = 30, now = Date.now() } = {}) {
  const pricing = readPricing();
  const runs = runCosts({ pricing });
  const ws = W.loadWorkspace();
  const series = lastDays(days, now).reverse();
  const week = lastDays(7, now);
  const today = [dayKey(now)];
  const sum = (filter, keys) => {
    let tokens = 0;
    let cost = 0;
    for (const r of runs) {
      if (!filter(r)) continue;
      const s = windowShare(r, keys);
      tokens += r.tokens * s;
      cost += r.cost * s;
    }
    return { tokens: Math.round(tokens), cost: round2(cost) };
  };
  const customers = ws.customers.map((c) => {
    const full = W.getCustomer(c.id) || {};
    const projects = ws.projects.filter((p) => p.customer === c.id).map((p) => {
      const roles = W.readRoles(c.id, p.id);
      const mine = (r) => r.owner?.customer === c.id && r.owner?.project === p.id;
      return {
        id: p.id,
        name: p.name || p.id,
        week: sum(mine, week),
        month: sum(mine, series),
        week_token_budget: roles.budget?.week_tokens || null,
        week_cost_budget: roles.budget?.week_cost || null,
        paused: !!roles.paused,
        paused_reason: roles.paused_reason || null,
        runs: runs.filter(mine).length,
      };
    });
    const mine = (r) => r.owner?.customer === c.id;
    return {
      id: c.id,
      name: full.name || c.id,
      today: sum(mine, today),
      week: sum(mine, week),
      month: sum(mine, series),
      week_token_budget: full.week_token_budget || null,
      week_cost_budget: full.week_cost_budget || null,
      paused: !!full.paused,
      paused_reason: full.paused_reason || null,
      projects,
    };
  });
  const daily = series.map((d) => {
    const by = {};
    let cost = 0;
    let tokens = 0;
    for (const r of runs) {
      const s = r.per_day[d] || 0;
      if (!s) continue;
      const k = r.owner?.customer || "unassigned";
      by[k] = round2((by[k] || 0) + r.cost * s);
      cost += r.cost * s;
      tokens += r.tokens * s;
    }
    return { day: d, cost: round2(cost), tokens: Math.round(tokens), by_customer: by };
  });
  const tiers = {};
  for (const t of TIERS) tiers[t] = { tokens: 0, cost: 0, rate: round2(blendedRate(pricing, t)) };
  for (const r of runs) {
    const s = windowShare(r, series);
    for (const [t, tok] of Object.entries(r.by_tier)) {
      if (!tiers[t]) continue;
      tiers[t].tokens += Math.round(tok * s);
      tiers[t].cost = round2(tiers[t].cost + (tok / 1e6) * blendedRate(pricing, t) * s);
    }
  }
  const all = () => true;
  return {
    generated_at: new Date(now).toISOString(),
    currency: pricing.currency,
    pricing: { as_of: pricing.as_of, note: pricing.note, blend: pricing.blend, tiers: pricing.tiers },
    totals: { today: sum(all, today), week: sum(all, week), month: sum(all, series), unassigned_week: sum((r) => !r.owner, week) },
    days,
    daily,
    customers,
    tiers,
    // Amalia's own small jobs (curator, playbook drafter, Product Owner), local or on Claude;
    // "saved" prices the local tokens at Haiku's blended rate.
    background: jobUsage({ days, now, haikuRate: blendedRate(pricing, "haiku") }),
    top_runs: runs
      .map((r) => ({ run_id: r.run_id, status: r.status, customer: r.owner?.customer || null, project: r.owner?.project || null, card: r.owner?.card || null, tokens: r.tokens, cost: round2(r.cost), by_tier: r.by_tier }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 10),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "report") {
    const i = rest.indexOf("--days");
    process.stdout.write(JSON.stringify(costReport({ days: i >= 0 ? Number(rest[i + 1]) || 30 : 30 }), null, 2) + "\n");
  } else {
    process.stderr.write("usage: node _costs.mjs report [--days 30]\n");
    process.exitCode = 2;
  }
}
