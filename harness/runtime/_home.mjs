#!/usr/bin/env node
// _home.mjs - the Home overview: one read across the workspace, the run store, costs,
// notifications and instructions. Zero dependencies; read-only. The console's HOME view and
// the daily digest email both use it.
//
// CLI:  node _home.mjs            JSON overview

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { costReport } from "./_costs.mjs";
import * as I from "./_instruct.mjs";
import * as N from "./_notify.mjs";
import { readJsonOr, readProgress, storeRoot } from "./_store.mjs";
import { openActors, traceForRun } from "./_trace.mjs";
import * as W from "./_workspace.mjs";

const LIVE = new Set(["running", "sleeping", "queued", "planning", "checkpoint", "awaiting_deploy_approval"]);
const WEEK_MS = 7 * 86400000;

function lastThought(runId) {
  // The newest narration line ("thought") or span summary: what the run is doing in words.
  try {
    const trace = traceForRun(runId);
    const open = trace.spans.filter((s) => s.open && s.status === "open");
    const latest = open.sort((a, b) => b.start - a.start)[0];
    const thought = [...(trace.marks || [])].reverse().find((m) => m.type === "thought" || m.name === "thought");
    return {
      actors: openActors(trace),
      doing: latest ? `${latest.actor || "?"}: ${latest.summary || latest.name}`.slice(0, 200) : null,
      thought: thought ? String(thought.summary || "").slice(0, 200) : null,
      since: latest ? new Date(latest.start).toISOString() : null,
    };
  } catch {
    return { actors: [], doing: null, thought: null, since: null };
  }
}

function priorityOrder(a, b) {
  return (a.priority || 3) - (b.priority || 3) || String(a.updated || "").localeCompare(String(b.updated || ""));
}

/**
 * Everything Home shows. `dispatcher` is the console's view of _dispatcher.json (alive, rate
 * limit, mail status); without it the overview reads the file itself.
 */
export function buildHome({ now = Date.now(), dispatcher = null } = {}) {
  const ws = W.loadWorkspace();
  const disp = dispatcher || dispatcherFromStore(now);
  let costs = null;
  try {
    costs = costReport({ days: 7, now });
  } catch {
    costs = null;
  }
  const costCust = new Map((costs?.customers || []).map((c) => [c.id, c]));
  const totals = { customers: ws.customers.length, projects: ws.projects.length, backlog: 0, ready: 0, in_progress: 0, review: 0, needs_you: 0, done: 0, blocked: 0, done_week: 0, running_runs: 0, waiting_runs: 0, sleeping_runs: 0, agents_working: 0 };
  const needsYou = [];
  const todo = [];
  const working = [];
  const upcoming = [];
  const alerts = [];
  const seenRuns = new Set();

  const customers = ws.customers.map((c) => {
    const full = W.getCustomer(c.id) || {};
    const cc = costCust.get(c.id);
    const projects = ws.projects.filter((p) => p.customer === c.id).map((p) => {
      const board = W.readBoard(p.customer, p.id);
      const roles = W.readRoles(p.customer, p.id);
      const counts = Object.fromEntries(W.COLUMNS.map((k) => [k, 0]));
      for (const card of board.cards || []) {
        counts[card.column] = (counts[card.column] || 0) + 1;
        totals[card.column] = (totals[card.column] || 0) + 1;
        const doneMove = card.column === "done" && [...(card.history || [])].reverse().find((h) => h.to === "done");
        if (doneMove && now - Date.parse(doneMove.ts) < WEEK_MS) totals.done_week += 1;
        const base = { customer: p.customer, customer_name: full.name || c.id, project: p.id, project_name: p.name || p.id, card: card.id, title: card.title, role: card.role || null, model: card.model || null, priority: card.priority || 3 };
        if (card.column === "needs_you") {
          const since = [...(card.history || [])].reverse().find((h) => h.to === "needs_you");
          const todo = W.isQuestions(card)
            ? { kind: "questions", orientation: card.orientation || null, request: card.request || null, questions: card.questions || [], about: card.about || [] }
            : {};
          needsYou.push({ ...base, ask: card.ask || null, run_id: card.active_run_id || null, run_status: card.last_run_status || null, since: since?.ts || card.updated || null, ...todo });
        }
        if (card.column === "ready" || card.column === "backlog") todo.push({ ...base, column: card.column, ask: card.ask || null, updated: card.updated, external: card.external?.source || null });
        if (card.active_run_id && !seenRuns.has(card.active_run_id)) {
          seenRuns.add(card.active_run_id);
          const progress = readProgress(card.active_run_id);
          if (progress && LIVE.has(progress.status)) {
            const t = lastThought(card.active_run_id);
            working.push({ ...base, run_id: card.active_run_id, status: progress.status, iteration: progress.iteration ?? null, tokens: Number(progress.tokens_spent) || 0, sleeping_until: card.sleeping_until || null, ...t });
          }
        }
      }
      const sched = W.readSchedules(p.customer, p.id);
      for (const s of sched.schedules || []) {
        if (s.enabled && s.next_run_at) upcoming.push({ customer: p.customer, project: p.id, schedule: s.id, title: s.card_template?.title || s.id, cron: s.cron, next_run_at: s.next_run_at });
        if (!s.enabled && s.paused_reason && /failed/.test(s.paused_reason)) alerts.push({ level: "warn", kind: "schedule", customer: p.customer, project: p.id, text: `${p.customer}/${p.id} schedule ${s.id} paused: ${s.paused_reason}` });
      }
      const integ = W.readIntegrations(p.customer, p.id);
      const integrations = {};
      for (const k of W.INTEGRATIONS) {
        if (!integ[k]?.enabled) continue;
        const last = integ.last_sync?.[k] || null;
        integrations[k] = { ok: last ? last.ok !== false : null, at: last?.at || null, error: last?.ok === false ? last.error : null };
        if (last && last.ok === false) alerts.push({ level: "warn", kind: "sync", customer: p.customer, project: p.id, text: `${k === "github" ? "GitHub" : "ClickUp"} sync failing for ${p.customer}/${p.id}: ${last.error}` });
      }
      if (integ.wiki?.enabled) {
        const lp = integ.last_publish;
        integrations.wiki = { ok: lp ? lp.ok !== false : null, at: lp?.at || null, error: lp?.ok === false ? lp.error : null };
        if (lp && lp.ok === false) alerts.push({ level: lp.gave_up ? "crit" : "warn", kind: "wiki", customer: p.customer, project: p.id, card: lp.card, text: `Wiki publish ${lp.gave_up ? "gave up" : "failing"} for ${p.customer}/${p.id} card ${lp.card}: ${lp.error}` });
      }
      const pc = cc?.projects?.find((x) => x.id === p.id);
      const weekCost = pc?.week?.cost || 0;
      const weekTokens = pc?.week?.tokens || 0;
      const budgetCost = roles.budget?.week_cost || null;
      const budgetTokens = roles.budget?.week_tokens || null;
      const use = Math.max(budgetCost ? weekCost / budgetCost : 0, budgetTokens ? weekTokens / budgetTokens : 0);
      if (use >= 1) alerts.push({ level: "crit", kind: "budget", customer: p.customer, project: p.id, text: `${p.customer}/${p.id} is over its weekly budget; no new cards start` });
      else if (use >= 0.8) alerts.push({ level: "warn", kind: "budget", customer: p.customer, project: p.id, text: `${p.customer}/${p.id} has used ${Math.round(use * 100)}% of its weekly budget` });
      return {
        id: p.id,
        name: p.name || p.id,
        counts,
        paused: !!roles.paused,
        paused_reason: roles.paused_reason || null,
        week: { cost: weekCost, tokens: weekTokens },
        budget: { week_cost: budgetCost, week_tokens: budgetTokens, use: budgetCost || budgetTokens ? Math.round(use * 100) / 100 : null },
        integrations,
        background: W.projectBackground(p.customer, p.id),
      };
    });
    const weekCost = cc?.week?.cost || 0;
    if (full.week_cost_budget && weekCost >= full.week_cost_budget) alerts.push({ level: "crit", kind: "budget", customer: c.id, text: `${full.name || c.id} is over its weekly cost budget` });
    else if (full.week_cost_budget && weekCost >= 0.8 * full.week_cost_budget) alerts.push({ level: "warn", kind: "budget", customer: c.id, text: `${full.name || c.id} has used ${Math.round((weekCost / full.week_cost_budget) * 100)}% of its weekly cost budget` });
    if (full.paused) alerts.push({ level: "info", kind: "paused", customer: c.id, text: `${full.name || c.id} is paused${full.paused_reason ? `: ${full.paused_reason}` : ""}` });
    for (const p of projects) if (p.paused) alerts.push({ level: "info", kind: "paused", customer: c.id, project: p.id, text: `${c.id}/${p.id} is paused${p.paused_reason ? `: ${p.paused_reason}` : ""}` });
    return {
      id: c.id,
      name: full.name || c.id,
      paused: !!full.paused,
      allowed_hours: full.allowed_hours || null,
      timezone: full.timezone || null,
      week: { cost: weekCost, tokens: cc?.week?.tokens || 0 },
      today: { cost: cc?.today?.cost || 0, tokens: cc?.today?.tokens || 0 },
      budget: { week_cost: full.week_cost_budget || null },
      background: full.background || null,
      projects,
    };
  });

  // Runs started by hand (no card) still show as working.
  const index = readJsonOr(join(storeRoot(), "index.json"), { runs: [] });
  for (const r of Array.isArray(index.runs) ? index.runs : []) {
    if (!r?.id || seenRuns.has(r.id)) continue;
    const progress = readProgress(r.id);
    if (!progress || !LIVE.has(progress.status)) continue;
    seenRuns.add(r.id);
    const t = lastThought(r.id);
    working.push({ customer: null, project: r.project_path ? String(r.project_path).split(/[\\/]/).pop() : null, card: null, title: null, run_id: r.id, status: progress.status, iteration: progress.iteration ?? null, tokens: Number(progress.tokens_spent) || 0, sleeping_until: progress.rate_limit?.wake_at || null, ...t });
  }
  for (const w of working) {
    if (w.status === "sleeping") totals.sleeping_runs += 1;
    else if (w.status === "checkpoint" || w.status === "awaiting_deploy_approval") totals.waiting_runs += 1;
    else totals.running_runs += 1;
    totals.agents_working += w.actors.length;
  }

  if (disp && disp.present && !disp.alive) alerts.unshift({ level: "crit", kind: "dispatcher", text: "The dispatcher has not ticked for over three minutes: nothing new starts. Check the runner." });
  if (disp && !disp.present) alerts.unshift({ level: "info", kind: "dispatcher", text: "No dispatcher has run against this store yet; runs start only from your own Claude Code session." });
  if (disp?.paused) alerts.unshift({ level: "warn", kind: "dispatcher", text: `Dispatcher paused: ${disp.paused.reason}` });
  if (disp?.rate_limit && !disp.rate_limit.expired) alerts.unshift({ level: "warn", kind: "limit", text: `Usage limit: no launches until ${String(disp.rate_limit.wake_at || disp.rate_limit.resets_at || "the window resets")}` });
  if (disp?.mail?.last_error) alerts.push({ level: "warn", kind: "mail", text: `Email: ${disp.mail.last_error}` });

  const feed = N.listFeed({ limit: 25 });
  const failedMail = feed.filter((f) => f.email === "failed").length;
  const instructions = I.listInstructions({ limit: 25 });
  const pending = I.listInstructions({ status: "pending", limit: 50 });

  const order = { crit: 0, warn: 1, info: 2 };
  alerts.sort((a, b) => order[a.level] - order[b.level]);
  return {
    generated_at: new Date(now).toISOString(),
    totals,
    spend: {
      today: costs?.totals?.today || { cost: 0, tokens: 0 },
      week: costs?.totals?.week || { cost: 0, tokens: 0 },
      daily: (costs?.daily || []).map((d) => ({ day: d.day, cost: d.cost, tokens: d.tokens })),
      currency: "USD",
    },
    customers,
    needs_you: needsYou.sort((a, b) => String(a.since || "").localeCompare(String(b.since || ""))),
    todo: todo.sort((a, b) => (a.column === b.column ? 0 : a.column === "ready" ? -1 : 1) || priorityOrder(a, b)).slice(0, 14),
    working: working.sort((a, b) => (a.status === "running" ? -1 : 1) - (b.status === "running" ? -1 : 1)),
    upcoming: upcoming.sort((a, b) => a.next_run_at.localeCompare(b.next_run_at)).slice(0, 8),
    alerts,
    dispatcher: disp,
    notifications: { settings: N.readSettings(), feed, failed: failedMail },
    instructions: { recent: instructions, pending: pending.length },
  };
}

function dispatcherFromStore(now) {
  const state = readJsonOr(join(storeRoot(), "_dispatcher.json"), null);
  const updated = state && Date.parse(state.updated_at || "");
  return {
    present: !!state,
    alive: !!(updated && now - updated < 3 * 60 * 1000 + 30000),
    updated_at: state?.updated_at || null,
    children: state?.children || [],
    paused: state?.paused || null,
    rate_limit: existsSync(join(storeRoot(), "_rate_limit.json")) ? readJsonOr(join(storeRoot(), "_rate_limit.json"), null) : null,
    mail: state?.mail || null,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  process.stdout.write(JSON.stringify(buildHome(), null, 2) + "\n");
}
