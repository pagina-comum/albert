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
// teamDetail() is one room up close: the whole board in lanes, the roles a card may ask for,
// and a team feed (your messages, the product team's board moves, the agents' thoughts and
// verdicts) for the office's team chat. The console serves it at /api/office/<c>/<p>.
//
// CLI:  node _office.mjs                      JSON office
//       node _office.mjs <customer> <project> JSON team detail

import { pathToFileURL } from "node:url";
import { buildHome } from "./_home.mjs";
import { listInstructions } from "./_instruct.mjs";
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
  // A todo for you (questions) is the product owner's: it waits on you for it.
  if (card.kind === "questions") return "loop-product-owner";
  return card.role ? agentFor(card.role) : null;
}

/** Your messages to the product owner for one project, newest last (best effort). */
function poMessages(cust, proj) {
  try {
    return listInstructions({ limit: 300 }).filter((i) => i.action === "po" && i.target?.customer === cust && i.target?.project === proj).reverse();
  } catch {
    return [];
  }
}

function lastMove(card, to) {
  return [...(card.history || [])].reverse().find((h) => h.to === to) || null;
}

/** The actor a "doing" line names ("loop-designer: T8: ..."), else null. */
function doingActor(doing) {
  const m = String(doing || "").match(/^([A-Za-z0-9._-]+):\s/);
  return m ? m[1] : null;
}

function teamFor(cust, proj, board, runs, allowed, po = []) {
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
  if (authors.has("product-owner") || po.length) add("loop-product-owner");
  if (authors.has("project-manager")) add("loop-project-manager");
  if (!order.length) for (const r of (allowed || []).slice(0, 3)) add(agentFor(r));
  return order.slice(0, MAX_TEAM);
}

/**
 * One member's state, most urgent first: asleep when the room cannot work (paused, over
 * budget, a usage limit), then working, waiting on you, angry over a blocked card, happy
 * after a recent DONE, else idle.
 */
// A todo is a card on this agent's plate that is not finished yet. A questions card waits on
// you, not on the product owner, so it does not keep the product owner at its desk.
const OPEN = new Set(["backlog", "ready", "in_progress", "review", "needs_you", "blocked"]);
function openTodos(name, board, po = []) {
  const cards = (board.cards || []).filter((c) => c.kind !== "questions" && OPEN.has(c.column) && cardAgent(c) === name);
  const mine = cards.length + (name === "loop-product-owner" ? po.filter((i) => ["queued", "waiting", "thinking"].includes(i.po?.status)).length : 0);
  return { todos: mine, next: cards.sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9))[0]?.title || null };
}

// Nothing left on its plate and nothing running: the agent takes a break in the lounge.
// Working agents stay at the desk, and so does anyone a card or a run is waiting on.
function inLounge(state, todos) {
  return todos === 0 && !["working", "waiting"].includes(state);
}

function memberState(name, { runs, board, roomAsleep, now, po = [] }) {
  if (roomAsleep) return { state: "sleeping", why: roomAsleep };
  if (name === "loop-product-owner") {
    const busy = po.find((i) => i.po?.status === "thinking");
    if (busy) return { state: "working", why: `reading your message: ${String(busy.text).split("\n")[0].slice(0, 80)}` };
    const queued = po.find((i) => ["queued", "waiting"].includes(i.po?.status));
    if (queued) return { state: queued.po.status === "waiting" ? "sleeping" : "idle", why: queued.po.status === "waiting" ? `waiting: ${queued.po.reason || "the runner"}` : "your message is next" };
  }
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

// Kept and proposed memory entries for a project (its own and its customer's), by kind.
function memorySummary(cust, proj) {
  if (!W.readMemory) return null;
  try {
    const entries = [...W.readMemory(cust).entries, ...W.readMemory(cust, proj).entries];
    const by_kind = {};
    let active = 0;
    let proposed = 0;
    for (const e of entries) {
      if (e.status === "active") {
        active++;
        by_kind[e.kind] = (by_kind[e.kind] || 0) + 1;
      } else if (e.status === "proposed") proposed++;
    }
    return { active, proposed, by_kind };
  } catch {
    return null;
  }
}

export function buildOffice({ now = Date.now(), dispatcher = null } = {}) {
  const home = buildHome({ now, dispatcher });
  const limited = !!(home.dispatcher?.rate_limit && !home.dispatcher.rate_limit.expired);
  const totals = { teams: 0, working: 0, waiting: 0, sleeping: 0, angry: 0, happy: 0, idle: 0, lounge: 0, running_rooms: 0, needs_you: home.totals.needs_you || 0 };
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
      const po = poMessages(c.id, p.id);
      const team = teamFor(c.id, p.id, board, runs, roles.allowed_roles, po).map((name) => {
        const s = memberState(name, { runs, board, roomAsleep, now, po });
        const t = openTodos(name, board, po);
        const lounge = inLounge(s.state, t.todos);
        totals[s.state] = (totals[s.state] || 0) + 1;
        if (lounge) totals.lounge += 1;
        return { agent: name, role: name.replace(/^loop-/, ""), ...s, why: s.why ? String(s.why).slice(0, 140) : null, todos: t.todos, next_todo: t.next ? String(t.next).slice(0, 80) : null, lounge };
      });
      const status = roomStatus({ ...p, paused_any: !!(c.paused || p.paused) }, runs);
      // a room with a live run is running even when something there also waits on you
      if (runs.some((r) => RUNNING.has(r.status))) totals.running_rooms += 1;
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
        // The memory library on the lounge shelf: kept entries by kind, and proposals waiting.
        memory: memorySummary(c.id, p.id),
        // The whiteboard: a few titles per live column, so the room shows what is on the wall.
        wall: Object.fromEntries(["ready", "in_progress", "needs_you", "done"].map((k) => [k, board.cards.filter((x) => x.column === k).slice(-4).map((x) => ({ id: x.id, title: x.title.slice(0, 60), role: x.role || null }))])),
      };
    }),
  }));
  // Runs started by hand, outside any project, still have someone at work.
  const loose = home.working.filter((w) => !w.customer);
  return { generated_at: home.generated_at, totals, customers, loose_runs: loose.map((r) => ({ run_id: r.run_id, project: r.project, status: r.status, actors: r.actors, doing: r.doing })), dispatcher: { alive: !!home.dispatcher?.alive, limited } };
}

// ---------------------------------------------------------------- one team up close

// The board's lanes as the office draws them, top to bottom. Review counts as doing: from the
// room it is the team still at work on it.
export const LANES = ["backlog", "ready", "in_progress", "needs_you", "blocked", "done"];
const FEED_MAX = 60;
const FEED_WINDOW_MS = 7 * 24 * 3600 * 1000;
const iso = (t) => new Date(typeof t === "number" ? t : Date.parse(t) || 0).toISOString();
const who = (by) => (["console", "human", "email", "user"].includes(by) ? "you" : String(by || "someone"));

function slimCard(c) {
  const h = c.history || [];
  const last = h[h.length - 1] || {};
  return {
    id: c.id,
    title: String(c.title || "").slice(0, 120),
    goal: c.goal ? String(c.goal).slice(0, 400) : null,
    role: c.role || null,
    priority: c.priority ?? null,
    column: c.column,
    ask: c.ask ? String(c.ask).slice(0, 300) : null,
    depends_on: c.depends_on || [],
    initiator: c.initiator || null,
    run_id: c.active_run_id || null,
    kind: c.kind || null,
    orientation: c.orientation ? String(c.orientation).slice(0, 600) : null,
    questions: c.kind === "questions"
      ? (c.questions || []).map((q) => ({ id: q.id, q: q.q, why: q.why || null, options: q.options || [], suggested: q.suggested || null, answer: q.answer ?? null, assumed: !!q.assumed }))
      : undefined,
    updated: last.ts || null,
    by: last.by ? who(last.by) : null,
    history: h.slice(-3).map((x) => ({ ts: x.ts, by: who(x.by), from: x.from ?? null, to: x.to, note: x.note ? String(x.note).slice(0, 200) : null })),
  };
}

function lanesOf(board) {
  const lanes = Object.fromEntries(LANES.map((k) => [k, []]));
  for (const c of board.cards || []) {
    const k = c.column === "review" ? "in_progress" : c.column;
    if (lanes[k]) lanes[k].push(c);
  }
  // Highest priority first (1 is highest), then oldest; done shows the newest first.
  const prio = (c) => (c.priority == null ? 9 : Number(c.priority));
  for (const k of LANES) {
    lanes[k].sort((a, b) => prio(a) - prio(b));
    if (k === "done") lanes[k].sort((a, b) => String((b.history || []).at(-1)?.ts || "").localeCompare(String((a.history || []).at(-1)?.ts || "")));
    lanes[k] = lanes[k].map(slimCard);
  }
  return lanes;
}

function moveText(card, h) {
  const t = `${card.id} "${String(card.title || "").slice(0, 60)}"`;
  if (!h.from) return `added ${t} to ${h.to}${h.note ? `: ${h.note}` : ""}`;
  if (h.from === h.to) return `${card.id}: ${h.note || "updated"}`;
  return `moved ${t} ${h.from} > ${h.to}${h.note ? `: ${h.note}` : ""}`;
}

/** Your messages, board moves and the agents' own lines for one project, oldest first. */
function feedFor(cust, proj, board, runs, now) {
  const items = [];
  const since = now - FEED_WINDOW_MS;
  let instructions = [];
  try {
    instructions = listInstructions({ limit: 300 });
  } catch {
    // no instructions log yet
  }
  // A card you asked for is in the feed once, as your message, not again as "you added".
  const yours = new Set();
  // Cards the product owner made from your message: its reply says so once.
  const poMade = new Set();
  for (const i of instructions) {
    if (i.target?.customer !== cust || i.target?.project !== proj) continue;
    for (const m of String(i.result || "").matchAll(/\b([A-Z]+-\d+)\b/g)) yours.add(m[1]);
    // Your answers going back to the product owner are its business, not a new message.
    const internal = i.action === "po" && i.po?.mode === "plan" && /^Your earlier request:|^My answers to your questions/.test(i.text);
    if (!internal) items.push({ ts: i.ts, kind: "you", who: "you", text: i.text.slice(0, 400), action: i.action, mode: i.mode || null, to: i.action === "po" ? "product-owner" : null, card: i.target?.card || null, status: i.status, result: i.result || null });
    if (i.action !== "po" || !i.po) continue;
    for (const id of [...(i.po.cards || []), i.po.todo].filter(Boolean)) poMade.add(id);
    const st = i.po.status;
    const at = i.po.done_at || i.po.at || i.ts;
    if (st === "done") {
      const tail = i.po.todo ? ` Questions for you: ${i.po.todo}.` : "";
      items.push({ ts: at, kind: "agent", who: "loop-product-owner", text: `${i.po.reply || i.result || "done"}${tail}`.slice(0, 500), card: i.po.todo || null, todo: i.po.todo || null, cards: i.po.cards || [] });
    } else if (st === "thinking") {
      items.push({ ts: at, kind: "agent", who: "loop-product-owner", text: "reading your message...", pending: true });
    } else if (st === "waiting" || st === "failed") {
      items.push({ ts: at, kind: "agent", who: "loop-product-owner", text: `${st === "failed" ? "could not answer" : "waiting"}: ${i.po.reason || i.result || ""}`.slice(0, 300), pending: st === "waiting" });
    }
  }
  for (const c of board.cards || []) {
    for (const h of c.history || []) {
      if (!h.from && who(h.by) === "you" && yours.has(c.id)) continue;
      if (!h.from && h.by === "product-owner" && poMade.has(c.id)) continue;
      // Your answers to a todo are already in the feed as your messages.
      if (c.kind === "questions" && who(h.by) === "you") continue;
      items.push({ ts: h.ts, kind: "board", who: who(h.by), text: moveText(c, h), card: c.id });
    }
  }
  for (const r of runs) {
    let tr = null;
    try {
      tr = traceForRun(r.run_id);
    } catch {
      continue;
    }
    for (const m of tr.marks || []) {
      if (m.type === "thought" || m.type === "chat.reply") items.push({ ts: iso(m.ts), kind: "agent", who: HARNESS.has(m.actor) ? "orchestrator" : m.actor, text: String(m.summary).slice(0, 300), run_id: r.run_id });
    }
    for (const x of tr.spans || []) {
      if (x.open || !x.end || HARNESS.has(x.actor || "") || !["ok", "fail", "failed", "error"].includes(x.status)) continue;
      if (!/^(verify|gate|review|producer)\./.test(x.name || "")) continue;
      const verdict = x.status === "ok" ? "PASS" : "FAIL";
      items.push({ ts: iso(x.end), kind: "agent", who: x.actor, text: `${verdict}: ${String(x.summary || x.name).slice(0, 200)}`, verdict, run_id: r.run_id });
    }
  }
  return items
    .filter((x) => x.ts && Date.parse(x.ts) >= since)
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
    .slice(-FEED_MAX);
}

/** One room up close, or null when there is no such project. */
export function teamDetail(customer, project, { now = Date.now(), dispatcher = null } = {}) {
  const office = buildOffice({ now, dispatcher });
  const cust = office.customers.find((c) => c.id === customer);
  const room = cust?.projects.find((p) => p.id === project);
  if (!room) return null;
  const board = W.readBoard(customer, project);
  const roles = W.readRoles(customer, project);
  return {
    generated_at: office.generated_at,
    customer: { id: cust.id, name: cust.name },
    room,
    lanes: lanesOf(board),
    roles: roles.allowed_roles || [],
    feed: feedFor(customer, project, board, room.runs, now),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [c, p] = process.argv.slice(2);
  process.stdout.write(JSON.stringify(c && p ? teamDetail(c, p) : buildOffice(), null, 2) + "\n");
}
