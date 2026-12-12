#!/usr/bin/env node
// _office.mjs - the Office: every customer's project as a room, and who is in it doing what.
// Read-only and zero-dependency, built on the Home overview so the two never disagree about
// what is running. The console serves it at /api/office; the Godot office draws it twice:
// a bird's-eye floor of all rooms, and one room up close.
//
// A team is the people a project actually uses: agents at work in its runs, the roles its
// cards ask for, and the product team when it planned cards. A project with none of those
// shows its allowed roles, so a new room is not empty.
//
// CLI:  node _office.mjs            JSON office

import { pathToFileURL } from "node:url";
import { buildHome } from "./_home.mjs";
import { traceForRun } from "./_trace.mjs";
import * as W from "./_workspace.mjs";

const RUNNING = new Set(["running", "queued", "planning"]);
const WAITING = new Set(["checkpoint", "awaiting_deploy_approval"]);
const MAX_TEAM = 8;
// A PASS is worth celebrating for a while, then the agent settles back down.
const HAPPY_MS = 2 * 3600 * 1000;
// Actors that are the harness itself, not team members.
const HARNESS = new Set(["controller", "chief", "albert", "orchestrator", "dispatcher", ""]);

// Reviewers drop in, judge, and leave: someone who finished in a run lately is still part of
// the team picture, with the verdict on their face.
const RECENT_MS = 20 * 60 * 1000;

const agentFor = (role) => `loop-${role}`;

/** actor -> { status, end, summary } for the newest finished span of each actor lately. */
function recentActors(runId, now) {
  const out = new Map();
  try {
    const spans = traceForRun(runId).spans.filter((x) => !x.open && x.end).sort((a, b) => b.end - a.end);
    for (const x of spans) {
      if (HARNESS.has(x.actor || "") || out.has(x.actor) || now - x.end > RECENT_MS) continue;
      out.set(x.actor, { status: x.status, end: x.end, summary: x.summary || x.name });
    }
  } catch {
    // no trace yet: the run is too new to have finished anything
  }
  return out;
}

/** Who did a card's work: its role's agent. */
function cardAgent(card) {
  return card.role ? agentFor(card.role) : null;
}

function lastMove(card, to) {
  return [...(card.history || [])].reverse().find((h) => h.to === to) || null;
}

/** The actor a "doing" line names ("loop-designer: T8: ..."), else null. */
function doingActor(doing) {
  const m = String(doing || "").match(/^([A-Za-z0-9._-]+):\s/);
  return m ? m[1] : null;
}

function teamFor(cust, proj, board, runs, allowed) {
  const order = [];
  const add = (n) => {
    if (n && !HARNESS.has(n) && !order.includes(n)) order.push(n);
  };
  for (const r of runs) for (const a of r.actors || []) add(a);
  for (const r of runs) for (const a of (r.recent || new Map()).keys()) add(a);
  // Live cards first: the people at work or about to be.
  const rank = { in_progress: 0, needs_you: 1, review: 2, ready: 3, blocked: 4, backlog: 5, done: 6 };
  const cards = [...(board.cards || [])].sort((a, b) => (rank[a.column] ?? 9) - (rank[b.column] ?? 9));
  for (const c of cards) add(cardAgent(c));
  const authors = new Set((board.cards || []).flatMap((c) => (c.history || []).map((h) => h.by)));
  if (authors.has("product-owner")) add("loop-product-owner");
  if (authors.has("project-manager")) add("loop-project-manager");
  if (!order.length) for (const r of (allowed || []).slice(0, 3)) add(agentFor(r));
  return order.slice(0, MAX_TEAM);
}

/**
 * One member's state, most urgent first: asleep when the room cannot work (paused, over
 * budget, a usage limit), then working, waiting on you, angry over a blocked card, happy
 * after a recent DONE, else idle.
 */
function memberState(name, { runs, board, roomAsleep, now }) {
  if (roomAsleep) return { state: "sleeping", why: roomAsleep };
  const mine = (c) => cardAgent(c) === name;
  for (const r of runs) {
    const inRun = (r.actors || []).includes(name) || doingActor(r.doing) === name || (board.cards || []).some((c) => mine(c) && c.active_run_id === r.run_id);
    if (!inRun) continue;
    if (r.status === "sleeping") return { state: "sleeping", why: "usage limit" };
    if (RUNNING.has(r.status) && (r.actors || []).includes(name)) {
      const doing = doingActor(r.doing) === name ? String(r.doing).replace(/^[^:]+:\s*/, "") : null;
      return { state: "working", why: doing || r.thought || r.title || "at work", run_id: r.run_id };
    }
    if (WAITING.has(r.status)) return { state: "waiting", why: "waiting for you", run_id: r.run_id };
  }
  const lately = runs.map((r) => r.recent?.get(name)).filter(Boolean).sort((a, b) => b.end - a.end)[0];
  const failed = lately && /fail|error/i.test(lately.status);
  if (failed) return { state: "angry", why: `FAIL: ${lately.summary}` };
  const needs = (board.cards || []).find((c) => mine(c) && c.column === "needs_you");
  if (needs) return { state: "waiting", why: needs.ask || needs.title };
  const blocked = (board.cards || []).find((c) => mine(c) && c.column === "blocked");
  if (blocked) return { state: "angry", why: `blocked: ${blocked.title}` };
  if (lately && lately.status === "ok") return { state: "happy", why: `PASS: ${lately.summary}` };
  const done = (board.cards || [])
    .filter((c) => mine(c) && c.column === "done")
    .map((c) => ({ c, at: Date.parse(lastMove(c, "done")?.ts || c.updated || "") }))
    .filter((x) => x.at && now - x.at < HAPPY_MS)
    .sort((a, b) => b.at - a.at)[0];
  if (done) return { state: "happy", why: `done: ${done.c.title}` };
  return { state: "idle", why: null };
}

/** The room's headline: what a person glancing at the floor should notice first. */
function roomStatus(p, runs) {
  if (p.paused_any) return "paused";
  if (p.counts.needs_you > 0 || runs.some((r) => WAITING.has(r.status))) return "needs_you";
  if (runs.some((r) => RUNNING.has(r.status))) return "running";
  if (runs.some((r) => r.status === "sleeping")) return "sleeping";
  if (p.counts.blocked > 0) return "blocked";
  if (p.counts.ready > 0 || p.counts.in_progress > 0) return "ready";
  return "idle";
}

export function buildOffice({ now = Date.now(), dispatcher = null } = {}) {
  const home = buildHome({ now, dispatcher });
  const limited = !!(home.dispatcher?.rate_limit && !home.dispatcher.rate_limit.expired);
  const totals = { teams: 0, working: 0, waiting: 0, sleeping: 0, angry: 0, happy: 0, idle: 0, running_rooms: 0, needs_you: home.totals.needs_you || 0 };
  const customers = home.customers.map((c) => ({
    id: c.id,
    name: c.name,
    paused: c.paused,
    background: c.background,
    projects: c.projects.map((p) => {
      const board = W.readBoard(c.id, p.id);
      const roles = W.readRoles(c.id, p.id);
      const runs = home.working.filter((w) => w.customer === c.id && w.project === p.id).map((w) => ({ ...w, recent: recentActors(w.run_id, now) }));
      const overBudget = p.budget?.use != null && p.budget.use >= 1;
      const roomAsleep = c.paused ? "customer paused" : p.paused ? p.paused_reason || "project paused" : overBudget ? "over budget" : limited ? "usage limit" : null;
      const team = teamFor(c.id, p.id, board, runs, roles.allowed_roles).map((name) => {
        const s = memberState(name, { runs, board, roomAsleep, now });
        totals[s.state] = (totals[s.state] || 0) + 1;
        return { agent: name, role: name.replace(/^loop-/, ""), ...s, why: s.why ? String(s.why).slice(0, 140) : null };
      });
      const status = roomStatus({ ...p, paused_any: !!(c.paused || p.paused) }, runs);
      if (status === "running") totals.running_rooms += 1;
      totals.teams += 1;
      return {
        id: p.id,
        name: p.name,
        customer: c.id,
        status,
        paused: !!(c.paused || p.paused),
        paused_reason: c.paused ? "customer paused" : p.paused_reason,
        over_budget: overBudget,
        counts: p.counts,
        background: p.background,
        week: p.week,
        budget: p.budget,
        integrations: p.integrations,
        team,
        runs: runs.map((r) => ({ run_id: r.run_id, card: r.card, title: r.title, status: r.status, iteration: r.iteration, tokens: r.tokens, actors: r.actors, doing: r.doing, thought: r.thought, since: r.since, sleeping_until: r.sleeping_until })),
        needs_you: board.cards.filter((x) => x.column === "needs_you").map((x) => ({ card: x.id, title: x.title, ask: x.ask || null })).slice(0, 3),
        // The whiteboard: a few titles per live column, so the room shows what is on the wall.
        wall: Object.fromEntries(["ready", "in_progress", "needs_you", "done"].map((k) => [k, board.cards.filter((x) => x.column === k).slice(-4).map((x) => ({ id: x.id, title: x.title.slice(0, 60), role: x.role || null }))])),
      };
    }),
  }));
  // Runs started by hand, outside any project, still have someone at work.
  const loose = home.working.filter((w) => !w.customer);
  return { generated_at: home.generated_at, totals, customers, loose_runs: loose.map((r) => ({ run_id: r.run_id, project: r.project, status: r.status, actors: r.actors, doing: r.doing })), dispatcher: { alive: !!home.dispatcher?.alive, limited } };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  process.stdout.write(JSON.stringify(buildOffice(), null, 2) + "\n");
}
