#!/usr/bin/env node
// _workspace.mjs - customers, projects, roles, Kanban boards, schedules and triggers.
// The ONLY module that writes the workspace. Zero dependencies; library and CLI.
//
// Model (borrowed from open.bot's Organization -> Bot -> Routine/Goal, Paperclip's
// company -> project -> issue with execution locks, and Hermes's dispatcher board):
//
//   <workspace>/workspace.json                       customers[], projects[]
//   <workspace>/customers/<cust>/customer.json       name, timezone, allowed_hours, week_token_budget
//   <workspace>/customers/<cust>/projects/<proj>/
//       roles.json      which producers may run, model cap, extra gates, budgets, wip, telemetry
//       board.json      columns, wip, cards[]
//       schedules.json  recurring card templates (cron) and event triggers
//       memory.json     what the team learned about the project (also one per customer)
//   <workspace>/looks.json                           per-agent look overrides (see _looks.mjs)
//   <workspace>/backgrounds/                         images a customer or project floor may use
//
// Backgrounds live on the customer (customer.json `background`) and the project (its
// workspace.json entry's `background`); the project's wins.
//
// Column rules: people and the chat move cards among backlog, ready and blocked, and may
// reopen a done card into ready with a note. Only the dispatcher moves a card into
// in_progress, review, needs_you or done, so the board can never claim work that no run did.
//
// ALBERT_WORKSPACE_ROOT overrides the root (tests, Docker). CLI: `node _workspace.mjs help`.

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCron, minIntervalMinutes, nextRun } from "./_cron.mjs";
import { childDir, isDir, isSafeSegment, readJsonOr, updateJson, workspaceRoot, writeJsonAtomic } from "./_store.mjs";
import { backgroundImageName, effectiveBackground, isAgentName, validateBackground, validateLook } from "./_looks.mjs";
import { describe, scanText } from "./_secrets.mjs";

export const COLUMNS = ["backlog", "ready", "in_progress", "review", "needs_you", "done", "blocked"];
export const HUMAN_COLUMNS = new Set(["backlog", "ready", "blocked"]);
export const ROLES = ["worker", "designer", "data-scientist", "researcher", "devops", "documenter"];
export const TIERS = ["haiku", "sonnet", "opus"];
export const MERGE_POLICIES = ["none", "auto_on_signoff"];
export const TELEMETRY = ["summaries", "narrated", "verbose"];
export const INITIATORS = ["human", "schedule", "event"];
// Who may write a card besides people and the dispatcher: the chat concierge and the two
// planning personas. Recorded in history so the board shows who planned what.
export const AUTHORS = ["user", "console", "chat", "product-owner", "project-manager", "dispatcher", "email"];
// Fields planning may change after a card exists. Policy (merge, deploy) is deliberately
// not here: loosening it is a person's call at card creation, never a persona's afterthought.
export const PLANNING_FIELDS = ["title", "goal", "success_criteria", "role", "model", "priority", "labels", "depends_on"];

export const DEFAULT_ROLES = {
  allowed_roles: ROLES.slice(),
  model_cap: "opus",
  extra_gates: [],
  tool_denylist: [],
  relax_for_schedule: false,
  telemetry: "summaries",
  wip: { in_progress: 1 },
  budget: { max_iterations_per_run: 30, max_tokens_per_run: 3000000, week_tokens: null, week_cost: null, wall_hours_per_run: 24 },
};

export const DEFAULT_SCHEDULES = {
  min_interval_minutes: 60,
  max_enabled: 10,
  auto_pause_after_failures: 3,
  schedules: [],
  triggers: [],
};

// --- paths -------------------------------------------------------------------------------

export function root() {
  return workspaceRoot();
}
function wsFile() {
  return join(root(), "workspace.json");
}
export function customerDir(cust) {
  return childDir(join(root(), "customers"), cust, "customer id");
}
export function projectDir(cust, proj) {
  return childDir(join(customerDir(cust), "projects"), proj, "project id");
}
const file = (cust, proj, name) => join(projectDir(cust, proj), name);

export function projectsRoot() {
  return process.env.ALBERT_PROJECTS_DIR || "/projects";
}

/** The project's code directory on this machine (absolute path stored, or relative to projectsRoot). */
export function projectPath(p) {
  if (!p || typeof p.path !== "string" || !p.path) return null;
  return isAbsolute(p.path) || /^[A-Za-z]:[\\/]/.test(p.path) ? p.path : join(projectsRoot(), p.path);
}

// --- reads ---------------------------------------------------------------------------------

export function loadWorkspace() {
  const ws = readJsonOr(wsFile(), null);
  return {
    version: 1,
    customers: Array.isArray(ws?.customers) ? ws.customers : [],
    projects: Array.isArray(ws?.projects) ? ws.projects : [],
  };
}

export function getCustomer(cust) {
  return readJsonOr(join(customerDir(cust), "customer.json"), null);
}

export function getProject(cust, proj) {
  return loadWorkspace().projects.find((p) => p.customer === cust && p.id === proj) || null;
}

export function readRoles(cust, proj) {
  const r = readJsonOr(file(cust, proj, "roles.json"), {});
  return {
    ...DEFAULT_ROLES,
    ...r,
    wip: { ...DEFAULT_ROLES.wip, ...(r.wip || {}) },
    budget: { ...DEFAULT_ROLES.budget, ...(r.budget || {}) },
  };
}

export function readBoard(cust, proj) {
  const b = readJsonOr(file(cust, proj, "board.json"), null);
  return normalizeBoard(b);
}

function normalizeBoard(b) {
  return {
    columns: COLUMNS.slice(),
    wip: { in_progress: 1, ...(b?.wip || {}) },
    next_seq: Number(b?.next_seq) > 0 ? Number(b.next_seq) : 1,
    cards: Array.isArray(b?.cards) ? b.cards : [],
  };
}

export function readSchedules(cust, proj) {
  const s = readJsonOr(file(cust, proj, "schedules.json"), {});
  return {
    ...DEFAULT_SCHEDULES,
    ...s,
    schedules: Array.isArray(s.schedules) ? s.schedules : [],
    triggers: Array.isArray(s.triggers) ? s.triggers : [],
  };
}

// --- writes -------------------------------------------------------------------------------

export function updateBoard(cust, proj, fn) {
  return updateJson(file(cust, proj, "board.json"), null, (b) => {
    const board = normalizeBoard(b);
    const out = fn(board);
    return out === undefined ? board : out;
  });
}

export function updateSchedules(cust, proj, fn) {
  return updateJson(file(cust, proj, "schedules.json"), {}, (s) => {
    const cur = { ...DEFAULT_SCHEDULES, ...s, schedules: s.schedules || [], triggers: s.triggers || [] };
    const out = fn(cur);
    return out === undefined ? cur : out;
  });
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

function parseHours(spec) {
  if (!spec) return null;
  const m = String(spec).match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error(`allowed hours must look like 07:00-23:00, got ${spec}`);
  return { start: `${m[1].padStart(2, "0")}:${m[2]}`, end: `${m[3].padStart(2, "0")}:${m[4]}` };
}

function parseDays(spec) {
  if (!spec) return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set();
  for (const part of String(spec).split(",")) {
    const [a, b] = part.split("-").map(Number);
    for (let d = a; d <= (b ?? a); d++) if (d >= 0 && d <= 6) out.add(d);
  }
  return [...out].sort();
}

export function addCustomer(id, { name, timezone, allowedHours, days, weekTokens, conventions } = {}) {
  if (!isSafeSegment(id)) throw new Error(`invalid customer id: ${id}`);
  mkdirSync(join(customerDir(id), "projects"), { recursive: true });
  const customer = {
    id,
    name: name || id,
    timezone: timezone || process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
    allowed_hours: allowedHours ? { ...parseHours(allowedHours), days: parseDays(days) } : null,
    week_token_budget: weekTokens ? Number(weekTokens) : null,
    conventions: conventions || "",
    created: new Date().toISOString(),
  };
  writeJsonAtomic(join(customerDir(id), "customer.json"), customer);
  updateJson(wsFile(), {}, (ws) => {
    const customers = (ws.customers || []).filter((c) => c.id !== id);
    customers.push({ id, name: customer.name });
    return { version: 1, customers, projects: ws.projects || [] };
  });
  return customer;
}

export function addProject(cust, id, { path, name, platform, baseBranch } = {}) {
  if (!getCustomer(cust)) throw new Error(`no such customer: ${cust}`);
  if (!isSafeSegment(id)) throw new Error(`invalid project id: ${id}`);
  if (!path) throw new Error("project needs --path (absolute, or relative to the projects folder)");
  const dir = projectDir(cust, id);
  mkdirSync(dir, { recursive: true });
  const project = {
    id,
    customer: cust,
    name: name || id,
    path,
    platform: platform || (process.platform === "win32" ? "windows" : "linux"),
    base_branch: baseBranch || null,
    created: new Date().toISOString(),
  };
  updateJson(wsFile(), {}, (ws) => {
    const projects = (ws.projects || []).filter((p) => !(p.customer === cust && p.id === id));
    projects.push(project);
    return { version: 1, customers: ws.customers || [], projects };
  });
  updateJson(join(dir, "roles.json"), {}, (r) => (Object.keys(r).length ? r : { ...DEFAULT_ROLES }));
  updateJson(join(dir, "board.json"), null, (b) => normalizeBoard(b));
  updateJson(join(dir, "schedules.json"), {}, (s) => (Object.keys(s).length ? s : { ...DEFAULT_SCHEDULES }));
  return project;
}

// --- editing customers and projects ---------------------------------------------------------
//
// The console's CONFIG menu edits what addCustomer and addProject wrote. Ids never change: run
// folders, cards and links all carry them. Spend controls, roles, backgrounds and integrations
// have their own setters below.

export function updateCustomer(cust, patch = {}) {
  const cur = getCustomer(cust);
  if (!cur) throw new Error(`no such customer: ${cust}`);
  const known = ["name", "timezone", "allowed_hours", "days", "conventions"];
  for (const k of Object.keys(patch)) if (!known.includes(k)) throw new Error(`unknown customer setting ${k}; known: ${known.join(", ")}`);
  const next = { ...cur };
  if (patch.name !== undefined) next.name = String(patch.name || "").trim().slice(0, 80) || cust;
  if (patch.timezone !== undefined) {
    const tz = String(patch.timezone || "").trim();
    if (tz) {
      try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { throw new Error(`unknown time zone ${tz}`); }
    }
    next.timezone = tz || cur.timezone;
  }
  if (patch.allowed_hours !== undefined || patch.days !== undefined) {
    const spec = patch.allowed_hours !== undefined ? String(patch.allowed_hours || "").trim() : cur.allowed_hours ? `${cur.allowed_hours.start}-${cur.allowed_hours.end}` : "";
    const days = patch.days !== undefined ? String(patch.days || "").trim() : (cur.allowed_hours?.days || []).join(",");
    next.allowed_hours = spec ? { ...parseHours(spec), days: parseDays(days || undefined) } : null;
  }
  if (patch.conventions !== undefined) next.conventions = String(patch.conventions || "").slice(0, 2000);
  next.updated = new Date().toISOString();
  writeJsonAtomic(join(customerDir(cust), "customer.json"), next);
  updateJson(wsFile(), {}, (ws) => ({ ...ws, customers: (ws.customers || []).map((c) => (c.id === cust ? { ...c, name: next.name } : c)) }));
  return next;
}

export function updateProject(cust, proj, patch = {}) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  const known = ["name", "path", "base_branch", "platform"];
  for (const k of Object.keys(patch)) if (!known.includes(k)) throw new Error(`unknown project setting ${k}; known: ${known.join(", ")}`);
  if (patch.base_branch && (!/^[A-Za-z0-9._/-]+$/.test(patch.base_branch) || String(patch.base_branch).startsWith("-"))) throw new Error("base_branch must be a plain branch name");
  if (patch.platform && !["windows", "linux", "macos"].includes(patch.platform)) throw new Error("platform must be windows, linux or macos");
  let out = null;
  updateJson(wsFile(), {}, (ws) => {
    const projects = (ws.projects || []).map((p) => {
      if (!(p.customer === cust && p.id === proj)) return p;
      out = { ...p };
      if (patch.name !== undefined) out.name = String(patch.name || "").trim().slice(0, 80) || proj;
      if (patch.path !== undefined && String(patch.path).trim()) out.path = String(patch.path).trim();
      if (patch.base_branch !== undefined) out.base_branch = String(patch.base_branch || "").trim() || null;
      if (patch.platform !== undefined) out.platform = patch.platform;
      out.updated = new Date().toISOString();
      return out;
    });
    return { ...ws, projects };
  });
  return out;
}

// --- goals and rules --------------------------------------------------------------------------
//
// Standing direction for every card: goals say what the work is for (the product owner plans
// toward them), rules say how it must be done, and delivery says where code goes. A customer's
// goals.json applies to all its projects; a project's adds to it, and its delivery settings
// override the customer's. Rules marked `check` become a review gate on every task; delivery
// is enforced by the dispatcher (_guard.mjs), not just asked for.

export const MERGE_MODES = ["card", "human", "auto_on_signoff"];
export const MAX_GOALS = 12;
export const MAX_RULES = 20;
export const DEFAULT_DELIVERY = { base_branch: null, merge: "card", require_pr: true, protected_branches: [] };

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const goalsFile = (cust, proj) => join(proj ? projectDir(cust, proj) : customerDir(cust), "goals.json");

function cleanText(v, what, max) {
  const t = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return t;
}

function cleanBranch(b, what) {
  const t = String(b || "").trim();
  if (!t) return null;
  if (!BRANCH_RE.test(t) || t.startsWith("-") || t.includes("..")) throw new Error(`${what} must be a plain branch name`);
  return t;
}

/** Validate a goals document: { goals: [{text, target?}], rules: [{text, check?}], delivery: {...} }. */
export function validateGoals(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("goals must be an object");
  const known = ["goals", "rules", "delivery"];
  for (const k of Object.keys(input)) if (!known.includes(k)) throw new Error(`unknown goals field ${k}; known: ${known.join(", ")}`);
  const asItems = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\r?\n/) : []);
  const goals = [];
  for (const g of asItems(input.goals)) {
    const o = typeof g === "string" ? { text: g } : g || {};
    const text = cleanText(o.text, "a goal", 300);
    if (!text) continue;
    const target = cleanText(o.target, "a goal's target", 120);
    goals.push(target ? { text, target } : { text });
  }
  if (goals.length > MAX_GOALS) throw new Error(`at most ${MAX_GOALS} goals`);
  const rules = [];
  for (const r of asItems(input.rules)) {
    const o = typeof r === "string" ? { text: r } : r || {};
    const text = cleanText(o.text, "a rule", 300);
    if (!text) continue;
    rules.push(o.check === true || o.check === "true" ? { text, check: true } : { text });
  }
  if (rules.length > MAX_RULES) throw new Error(`at most ${MAX_RULES} rules`);
  const d = input.delivery || {};
  if (typeof d !== "object" || Array.isArray(d)) throw new Error("delivery must be an object");
  const dk = ["base_branch", "merge", "require_pr", "protected_branches"];
  for (const k of Object.keys(d)) if (!dk.includes(k)) throw new Error(`unknown delivery field ${k}; known: ${dk.join(", ")}`);
  const delivery = {};
  if (d.base_branch !== undefined) delivery.base_branch = cleanBranch(d.base_branch, "base_branch");
  if (d.merge !== undefined && d.merge !== null && d.merge !== "") {
    if (!MERGE_MODES.includes(d.merge)) throw new Error(`merge must be one of ${MERGE_MODES.join(", ")}`);
    delivery.merge = d.merge;
  }
  if (d.require_pr !== undefined && d.require_pr !== null && d.require_pr !== "") delivery.require_pr = d.require_pr === true || d.require_pr === "true";
  if (d.protected_branches !== undefined) {
    const list = (Array.isArray(d.protected_branches) ? d.protected_branches : String(d.protected_branches || "").split(/[,\s]+/)).map((b) => cleanBranch(b, "a protected branch")).filter(Boolean);
    if (list.length > 10) throw new Error("at most 10 protected branches");
    delivery.protected_branches = [...new Set(list)];
  }
  return { goals, rules, delivery };
}

/** The goals document of a customer (proj omitted) or a project, as stored. */
export function readGoals(cust, proj = null) {
  if (proj ? !getProject(cust, proj) : !getCustomer(cust)) throw new Error(proj ? `no such project: ${cust}/${proj}` : `no such customer: ${cust}`);
  const raw = readJsonOr(goalsFile(cust, proj), null);
  try {
    return raw ? validateGoals({ goals: raw.goals, rules: raw.rules, delivery: raw.delivery }) : { goals: [], rules: [], delivery: {} };
  } catch {
    // a hand-edited file with a mistake reads as empty rather than stopping every run
    return { goals: [], rules: [], delivery: {} };
  }
}

/** Replace a customer's or project's goals document (validated first). */
export function setGoals(cust, proj, input) {
  readGoals(cust, proj);
  const doc = validateGoals(input);
  writeJsonAtomic(goalsFile(cust, proj), { ...doc, updated: new Date().toISOString() });
  return doc;
}

/**
 * What applies to one project: the customer's goals and rules, then the project's, and
 * delivery with project over customer over defaults. The base branch is the project's own
 * base_branch when it has one. With require_pr, the base branch is always protected: work
 * reaches it only through a pull request.
 */
export function effectiveGoals(cust, proj) {
  const project = getProject(cust, proj);
  if (!project) throw new Error(`no such project: ${cust}/${proj}`);
  const c = readGoals(cust);
  const p = readGoals(cust, proj);
  const tag = (scope) => (x) => ({ ...x, scope });
  const delivery = { ...DEFAULT_DELIVERY, ...c.delivery, ...p.delivery };
  delivery.base_branch = project.base_branch || p.delivery.base_branch || c.delivery.base_branch || null;
  const prot = [...(c.delivery.protected_branches || []), ...(p.delivery.protected_branches || [])];
  if (delivery.require_pr && delivery.base_branch) prot.unshift(delivery.base_branch);
  delivery.protected_branches = [...new Set(prot)];
  return {
    goals: [...c.goals.map(tag("customer")), ...p.goals.map(tag("project"))],
    rules: [...c.rules.map(tag("customer")), ...p.rules.map(tag("project"))],
    delivery,
  };
}

// --- project memory -----------------------------------------------------------------------
//
// What the team has learned about a customer or a project: architecture, conventions,
// decisions, pitfalls, build and test commands, and words that mean something special here.
// customers/<c>/memory.json and customers/<c>/projects/<p>/memory.json, never in the repository.
// Active entries go into every run's goal.md (memoryBlock) within a size budget; entries a run
// suggests arrive as `proposed` and wait for the owner unless their kind is auto-accepted.
// Nothing that looks like a credential is ever stored (_secrets.mjs).

export const MEMORY_KINDS = ["architecture", "convention", "decision", "pitfall", "command", "glossary"];
export const MEMORY_STATUS = ["active", "proposed", "retired"];
export const MAX_MEMORY = 200;
export const DEFAULT_MEMORY_SETTINGS = { budget_tokens: 2000, auto_accept: [] };
const memoryFile = (cust, proj) => join(proj ? projectDir(cust, proj) : customerDir(cust), "memory.json");

function memoryScope(cust, proj) {
  if (proj ? !getProject(cust, proj) : !getCustomer(cust)) throw new Error(proj ? `no such project: ${cust}/${proj}` : `no such customer: ${cust}`);
}

function normalizeMemory(m) {
  const s = m?.settings || {};
  const budget = Number(s.budget_tokens);
  return {
    next_seq: Number(m?.next_seq) > 0 ? Number(m.next_seq) : 1,
    settings: {
      budget_tokens: Number.isFinite(budget) && budget >= 200 && budget <= 20000 ? Math.round(budget) : DEFAULT_MEMORY_SETTINGS.budget_tokens,
      auto_accept: (Array.isArray(s.auto_accept) ? s.auto_accept : []).filter((k) => MEMORY_KINDS.includes(k)),
    },
    entries: Array.isArray(m?.entries) ? m.entries : [],
  };
}

export function readMemory(cust, proj = null) {
  memoryScope(cust, proj);
  return normalizeMemory(readJsonOr(memoryFile(cust, proj), null));
}

function updateMemory_(cust, proj, fn) {
  memoryScope(cust, proj);
  let result;
  updateJson(memoryFile(cust, proj), null, (m) => {
    const doc = normalizeMemory(m);
    result = fn(doc);
    return doc;
  });
  return result;
}

const sameText = (a, b) => String(a).toLowerCase().replace(/\s+/g, " ").trim() === String(b).toLowerCase().replace(/\s+/g, " ").trim();

function memoryText(v, what, max) {
  const t = cleanText(v, what, max);
  if (!t) return t;
  const found = scanText(t);
  if (found.length) throw new Error(`${what} looks like it contains a secret (${describe(found)}); memory never stores credentials`);
  return t;
}

/** Validated fields of a memory entry (partial when `partial`). */
export function memoryFields(input = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || input.kind !== undefined) {
    if (!MEMORY_KINDS.includes(input.kind)) throw new Error(`kind must be one of ${MEMORY_KINDS.join(", ")}`);
    out.kind = input.kind;
  }
  if (!partial || input.text !== undefined) {
    const text = memoryText(input.text, "a memory entry", 600);
    if (!text) throw new Error("a memory entry needs text");
    out.text = text;
  }
  if (input.evidence !== undefined) out.evidence = memoryText(input.evidence, "its evidence", 300) || null;
  if (input.pinned !== undefined) out.pinned = input.pinned === true || input.pinned === "true";
  if (input.status !== undefined) {
    if (!MEMORY_STATUS.includes(input.status)) throw new Error(`status must be one of ${MEMORY_STATUS.join(", ")}`);
    out.status = input.status;
  }
  return out;
}

const MEMORY_SOURCES = new Set(["you", "product-owner", "project-manager", "curator", "playbook"]);
function memorySource(by, run) {
  if (run) return `run:${run}`;
  if (["user", "console", "chat", "email"].includes(by)) return "you";
  return MEMORY_SOURCES.has(by) ? by : "you";
}

/**
 * Add an entry. People's entries are active at once; a run's (by "curator") are proposed
 * unless their kind is in the scope's auto_accept list. The same text already there is
 * returned instead of duplicated.
 */
export function addMemory(cust, proj, input = {}, { by = "user", run = null, card = null } = {}) {
  const f = memoryFields(input);
  return updateMemory_(cust, proj, (doc) => {
    const dup = doc.entries.find((e) => e.status !== "retired" && sameText(e.text, f.text));
    if (dup) return { ...dup, duplicate: true };
    if (doc.entries.filter((e) => e.status !== "retired").length >= MAX_MEMORY) throw new Error(`at most ${MAX_MEMORY} memory entries; retire some first`);
    const ts = new Date().toISOString();
    const fromRun = by === "curator" || by === "playbook";
    const status = f.status || (fromRun && !doc.settings.auto_accept.includes(f.kind) ? "proposed" : "active");
    const e = {
      id: `M-${doc.next_seq++}`,
      kind: f.kind,
      text: f.text,
      evidence: f.evidence || null,
      source: memorySource(by, run),
      card: card || null,
      status,
      pinned: !!f.pinned,
      created: ts,
      updated: ts,
      last_used: null,
      uses: 0,
    };
    doc.entries.push(e);
    return e;
  });
}

/** Change an entry's kind, text, evidence, pin or status. */
export function updateMemory(cust, proj, id, patch = {}) {
  const f = memoryFields(patch, { partial: true });
  return updateMemory_(cust, proj, (doc) => {
    const e = doc.entries.find((x) => x.id === id);
    if (!e) throw new Error(`no memory entry ${id}`);
    Object.assign(e, f, { updated: new Date().toISOString() });
    return e;
  });
}

/** Keep (optionally with edited text) or drop a proposed entry. */
export function decideMemory(cust, proj, id, decision, { text, kind } = {}) {
  if (!["keep", "drop"].includes(decision)) throw new Error("decision must be keep or drop");
  const f = decision === "keep" ? memoryFields({ ...(text !== undefined ? { text } : {}), ...(kind !== undefined ? { kind } : {}) }, { partial: true }) : {};
  return updateMemory_(cust, proj, (doc) => {
    const e = doc.entries.find((x) => x.id === id);
    if (!e) throw new Error(`no memory entry ${id}`);
    if (e.status !== "proposed") throw new Error(`${id} is ${e.status}, not proposed`);
    Object.assign(e, f, { status: decision === "keep" ? "active" : "retired", decided: decision, updated: new Date().toISOString() });
    return e;
  });
}

/** Remove an entry for good (forget). */
export function forgetMemory(cust, proj, id) {
  return updateMemory_(cust, proj, (doc) => {
    const i = doc.entries.findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`no memory entry ${id}`);
    return doc.entries.splice(i, 1)[0];
  });
}

export function setMemorySettings(cust, proj, patch = {}) {
  return updateMemory_(cust, proj, (doc) => {
    if (patch.budget_tokens !== undefined) {
      const n = Number(patch.budget_tokens);
      if (!Number.isFinite(n) || n < 200 || n > 20000) throw new Error("budget_tokens must be between 200 and 20000");
      doc.settings.budget_tokens = Math.round(n);
    }
    if (patch.auto_accept !== undefined) {
      const list = Array.isArray(patch.auto_accept) ? patch.auto_accept : String(patch.auto_accept || "").split(",").map((x) => x.trim()).filter(Boolean);
      for (const k of list) if (!MEMORY_KINDS.includes(k)) throw new Error(`auto_accept: unknown kind ${k}`);
      doc.settings.auto_accept = [...new Set(list)];
    }
    return doc.settings;
  });
}

// Pinned first, then the most used, then the newest; ties keep file order.
function rankMemory(entries) {
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (b.e.pinned - a.e.pinned) || ((b.e.uses || 0) - (a.e.uses || 0)) || String(b.e.updated).localeCompare(String(a.e.updated)) || a.i - b.i)
    .map((x) => x.e);
}

/** Rough token count: about four characters per token, enough for a budget. */
export const estimateTokens = (s) => Math.ceil(String(s || "").length / 4);

/**
 * The memory a run of this project gets: the customer's and the project's active entries,
 * ranked, within the project's token budget. Returns the markdown lines, the entry ids and a
 * short hash of the text, which the run records so the audit can show what an agent knew.
 */
export function memoryBlock(cust, proj, { budgetTokens } = {}) {
  const c = getCustomer(cust) ? readMemory(cust) : normalizeMemory(null);
  const p = readMemory(cust, proj);
  const budget = Number(budgetTokens) || p.settings.budget_tokens;
  const pool = rankMemory([
    ...c.entries.filter((e) => e.status === "active").map((e) => ({ ...e, scope: "customer" })),
    ...p.entries.filter((e) => e.status === "active").map((e) => ({ ...e, scope: "project" })),
  ]);
  const lines = [];
  const used = [];
  let tokens = 0;
  let left = 0;
  for (const e of pool) {
    const line = `- [${e.kind}] ${e.text}${e.scope === "customer" ? " (customer-wide)" : ""}`;
    const t = estimateTokens(line);
    if (tokens + t > budget) {
      left++;
      continue;
    }
    tokens += t;
    lines.push(line);
    used.push({ scope: e.scope, id: e.id });
  }
  const text = lines.join("\n");
  return {
    text,
    lines,
    entries: used,
    tokens,
    budget,
    left_out: left,
    hash: text ? createHash("sha256").update(text).digest("hex").slice(0, 12) : null,
  };
}

/** Count a use of the entries a run received. */
export function markMemoryUsed(cust, proj, used, ts = new Date().toISOString()) {
  for (const scope of ["customer", "project"]) {
    const ids = new Set(used.filter((u) => u.scope === scope).map((u) => u.id));
    if (!ids.size) continue;
    updateMemory_(cust, scope === "project" ? proj : null, (doc) => {
      for (const e of doc.entries) if (ids.has(e.id)) {
        e.uses = (e.uses || 0) + 1;
        e.last_used = ts;
      }
    });
  }
}

/** Active, unpinned entries nobody used for `days` days: candidates to retire. */
export function staleMemory(cust, proj, { days = 90, now = Date.now() } = {}) {
  const cut = now - days * 86400000;
  return readMemory(cust, proj).entries.filter((e) => e.status === "active" && !e.pinned && Date.parse(e.last_used || e.created) < cut);
}

// --- spend controls -------------------------------------------------------------------------
//
// Pause switches and weekly budgets the dispatcher checks before it starts a card
// (_costs.mjs spendBlock). A customer holds paused, week_token_budget and week_cost_budget;
// a project holds paused and budget.week_tokens / budget.week_cost in roles.json. Pausing
// never stops a run in flight: it only keeps new cards from starting.

function budgetNumber(v, what) {
  if (v === null || v === "" || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${what} must be a positive number or empty`);
  return n || null;
}

export function setSpendControls(cust, proj, patch = {}) {
  const known = ["paused", "paused_reason", "week_token_budget", "week_cost_budget"];
  for (const k of Object.keys(patch)) if (!known.includes(k)) throw new Error(`unknown spend control ${k}; known: ${known.join(", ")}`);
  const paused = patch.paused === undefined ? undefined : patch.paused === true || patch.paused === "true";
  const reason = patch.paused_reason === undefined ? undefined : String(patch.paused_reason || "").slice(0, 200) || null;
  if (!proj) {
    const cur = getCustomer(cust);
    if (!cur) throw new Error(`no such customer: ${cust}`);
    const next = { ...cur };
    if (paused !== undefined) {
      next.paused = paused;
      next.paused_reason = paused ? (reason ?? cur.paused_reason ?? null) : null;
    }
    if (patch.week_token_budget !== undefined) next.week_token_budget = budgetNumber(patch.week_token_budget, "week_token_budget");
    if (patch.week_cost_budget !== undefined) next.week_cost_budget = budgetNumber(patch.week_cost_budget, "week_cost_budget");
    writeJsonAtomic(join(customerDir(cust), "customer.json"), next);
    return next;
  }
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  updateJson(file(cust, proj, "roles.json"), {}, (r) => {
    const next = { ...r, budget: { ...(r.budget || {}) } };
    if (paused !== undefined) {
      next.paused = paused;
      next.paused_reason = paused ? (reason ?? r.paused_reason ?? null) : null;
    }
    if (patch.week_token_budget !== undefined) next.budget.week_tokens = budgetNumber(patch.week_token_budget, "week_token_budget");
    if (patch.week_cost_budget !== undefined) next.budget.week_cost = budgetNumber(patch.week_cost_budget, "week_cost_budget");
    return next;
  });
  return readRoles(cust, proj);
}

// --- integrations (GitHub issues, ClickUp tasks) -----------------------------------------
//
// integrations.json per project holds what to sync and how the last sync went. It never holds
// a token: tokens live in the runner's environment (GH_TOKEN, CLICKUP_TOKEN), so the console
// and the chat, which edit this file, never see one. _integrations.mjs does the network work.

// The board syncs (issues and tasks in, comments out) are INTEGRATIONS. The wiki is a separate
// setting in the same file: it only receives pages the documenter wrote (_wiki.mjs publishes).
export const INTEGRATIONS = ["github", "clickup"];
export const WIKI_PROVIDERS = ["clickup"];
const INTEGRATION_FIELDS = {
  github: { repository: "string", labels: "list", import: "bool", write_back: "bool", close_on_done: "bool", enabled: "bool" },
  clickup: { list_id: "string", tags: "list", import: "bool", write_back: "bool", done_status: "string", enabled: "bool" },
  wiki: { enabled: "bool", provider: "string", workspace_id: "string", doc_id: "string", parent_page_id: "string", assets_task_id: "string" },
};
const DEFAULT_INTEGRATION = {
  github: { enabled: false, repository: "", labels: ["albert"], import: true, write_back: true, close_on_done: false },
  clickup: { enabled: false, list_id: "", tags: ["albert"], import: true, write_back: true, done_status: "" },
  wiki: { enabled: false, provider: "clickup", workspace_id: "", doc_id: "", parent_page_id: "", assets_task_id: "" },
};

export function readIntegrations(cust, proj) {
  const r = readJsonOr(file(cust, proj, "integrations.json"), {});
  const out = { sync_requested_at: r.sync_requested_at || null, last_sync: r.last_sync || {} };
  for (const k of INTEGRATIONS) out[k] = { ...DEFAULT_INTEGRATION[k], ...(r[k] || {}) };
  out.wiki = { ...DEFAULT_INTEGRATION.wiki, ...(r.wiki || {}) };
  out.last_publish = r.last_publish || null;
  return out;
}

function coerceIntegration(kind, patch) {
  const spec = INTEGRATION_FIELDS[kind];
  if (!spec) throw new Error(`integration must be one of ${[...INTEGRATIONS, "wiki"].join(", ")}`);
  const out = {};
  for (const [k, v] of Object.entries(patch || {})) {
    const t = spec[k];
    if (!t) throw new Error(`${kind} has no setting ${k}; known: ${Object.keys(spec).join(", ")}`);
    if (t === "bool") out[k] = v === true || v === "true" || v === "1" || v === "on";
    else if (t === "list") out[k] = (Array.isArray(v) ? v : String(v || "").split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
    else out[k] = String(v ?? "").trim();
  }
  if (kind === "github" && out.repository && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(out.repository)) {
    throw new Error("github repository must look like owner/name");
  }
  if (kind === "clickup" && out.list_id && !/^[A-Za-z0-9_-]{1,40}$/.test(out.list_id)) throw new Error("clickup list_id must be the list's id (letters and digits)");
  if (kind === "wiki") {
    if (out.provider !== undefined && !WIKI_PROVIDERS.includes(out.provider)) throw new Error(`wiki provider must be one of ${WIKI_PROVIDERS.join(", ")}`);
    // ids go into API paths: plain ids only, never a URL or anything with a slash
    for (const k of ["workspace_id", "doc_id", "parent_page_id", "assets_task_id"]) {
      if (out[k] && !/^[A-Za-z0-9_-]{1,64}$/.test(out[k])) throw new Error(`wiki ${k} must be the plain id (letters, digits, - and _), not a link`);
    }
  }
  for (const l of [...(out.labels || []), ...(out.tags || [])]) {
    if (!/^[A-Za-z0-9 _.:\/-]{1,50}$/.test(l)) throw new Error(`invalid label or tag: ${l}`);
  }
  return out;
}

export function setIntegration(cust, proj, kind, patch) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  const clean = coerceIntegration(kind, patch);
  updateJson(file(cust, proj, "integrations.json"), {}, (r) => ({ ...r, [kind]: { ...DEFAULT_INTEGRATION[kind], ...(r[kind] || {}), ...clean } }));
  return readIntegrations(cust, proj);
}

/** Records the outcome of the last wiki publish (shown in CONFIG and on HOME). */
export function recordPublish(cust, proj, result) {
  updateJson(file(cust, proj, "integrations.json"), {}, (r) => ({ ...r, last_publish: { at: new Date().toISOString(), ...result } }));
}

// --- wiki pages: what was published, so the next run updates a page instead of adding one ---
//
// wiki.json per project: { pages: { <slug>: { kind, title, page_id, url, published_at, run,
// card, hash } } } and a copy of each page's last published Markdown in wiki/<slug>.md, which
// the documenter reads to update a page. Sections ("Walkthroughs", ...) keep their page ids too.

export const WIKI_KINDS = ["walkthrough", "feature", "faq", "release-notes", "process"];
export const WIKI_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function readWiki(cust, proj) {
  const r = readJsonOr(file(cust, proj, "wiki.json"), {});
  return { pages: r.pages || {}, sections: r.sections || {}, assets: r.assets || {}, playbooks: r.playbooks || {}, playbook_index_hash: r.playbook_index_hash || null, playbook_sync: r.playbook_sync || null };
}

export function wikiCopyPath(cust, proj, slug) {
  if (!WIKI_SLUG.test(slug)) throw new Error(`bad wiki slug: ${slug}`);
  return join(projectDir(cust, proj), "wiki", `${slug}.md`);
}

export function recordWikiPage(cust, proj, slug, entry, markdown) {
  if (!WIKI_SLUG.test(slug)) throw new Error(`bad wiki slug: ${slug}`);
  updateJson(file(cust, proj, "wiki.json"), {}, (r) => ({ ...r, pages: { ...(r.pages || {}), [slug]: { ...((r.pages || {})[slug] || {}), ...entry } } }));
  if (markdown !== undefined) {
    const p = wikiCopyPath(cust, proj, slug);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, markdown);
  }
}

export function recordWikiSection(cust, proj, kind, pageId) {
  updateJson(file(cust, proj, "wiki.json"), {}, (r) => ({ ...r, sections: { ...(r.sections || {}), [kind]: pageId } }));
}

/** Asks the runner to sync on its next tick; the console uses this instead of calling out. */
export function requestSync(cust, proj) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  updateJson(file(cust, proj, "integrations.json"), {}, (r) => ({ ...r, sync_requested_at: new Date().toISOString() }));
  return readIntegrations(cust, proj);
}

export function recordSync(cust, proj, kind, result) {
  updateJson(file(cust, proj, "integrations.json"), {}, (r) => ({
    ...r,
    last_sync: { ...(r.last_sync || {}), [kind]: { at: new Date().toISOString(), ...result } },
  }));
}

/** Updates a card's external link record (written-back markers); no column change. */
export function setCardExternal(cust, proj, id, patch) {
  let out = null;
  updateBoard(cust, proj, (board) => {
    const c = board.cards.find((x) => x.id === id);
    if (!c || !c.external) return board;
    c.external = { ...c.external, ...patch };
    out = c;
    return board;
  });
  return out;
}

/** Top-level wiki.json fields the publisher keeps (playbook index hash, last playbook sync). */
export function recordWikiState(cust, proj, patch) {
  updateJson(file(cust, proj, "wiki.json"), {}, (r) => {
    const out = { ...r };
    for (const [k, v] of Object.entries(patch)) {
      if (!["playbook_index_hash", "playbook_sync"].includes(k)) throw new Error(`unknown wiki state ${k}`);
      if (v === null) delete out[k];
      else out[k] = v;
    }
    return out;
  });
}

export function recordPlaybookPage(cust, proj, id, entry) {
  if (!PLAYBOOK_ID.test(id)) throw new Error(`bad playbook id: ${id}`);
  updateJson(file(cust, proj, "wiki.json"), {}, (r) => ({ ...r, playbooks: { ...(r.playbooks || {}), [id]: { ...((r.playbooks || {})[id] || {}), ...entry } } }));
}

// --- local models: which background jobs run on Ollama instead of Claude ---------------------
//
// <workspace>/models.json. Only Amalia's own small jobs can move: the memory curator, the
// playbook drafter and (not recommended: it cannot read the code) the Product Owner. Code work
// in runs always stays on Claude. The Ollama address must be on this machine or the local
// network, because the point is that the text never leaves it.

export const MODEL_JOBS = ["curator", "playbooks", "product-owner"];
export const MODEL_JOB_INFO = {
  curator: "Memory curator: proposes what the team should remember after a card is done.",
  playbooks: "Playbook drafter: turns repeated requests into a reusable playbook for you to approve.",
  "product-owner": "Product Owner replies: plans the backlog from your messages. Works better on Claude, which can read the code.",
};
const DEFAULT_MODELS = {
  ollama: { enabled: false, url: "", model: "qwen2.5:7b-instruct", num_ctx: 8192, timeout_s: 180 },
  jobs: { curator: { provider: "ollama", model: "" }, playbooks: { provider: "ollama", model: "" }, "product-owner": { provider: "claude", model: "" } },
  fallback: "claude",
};
const OLLAMA_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

/** True when url is http(s) to this machine, a Docker service name or a private network address. */
export function ollamaHostAllowed(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || h === "host.docker.internal" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^[a-z0-9-]{1,63}$/.test(h) && !/^\d+$/.test(h)) return true; // a single-label name: a Docker service such as "ollama"
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return /^f[cd][0-9a-f]{2}:/.test(h); // IPv6 unique local
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function modelsFile() {
  return join(root(), "models.json");
}

/** Saved settings over the defaults; ALBERT_OLLAMA_URL fills an empty address (Docker sets it). */
export function readModelSettings(env = process.env) {
  const s = readJsonOr(modelsFile(), {});
  const ollama = { ...DEFAULT_MODELS.ollama, ...(s.ollama || {}) };
  if (!ollama.url) ollama.url = env.ALBERT_OLLAMA_URL || "http://127.0.0.1:11434";
  const jobs = {};
  for (const j of MODEL_JOBS) jobs[j] = { ...DEFAULT_MODELS.jobs[j], ...((s.jobs || {})[j] || {}) };
  return { ollama, jobs, fallback: s.fallback === "wait" ? "wait" : "claude", updated_at: s.updated_at || null };
}

export function setModelSettings(patch = {}) {
  const cur = readJsonOr(modelsFile(), {});
  const next = { ollama: { ...(cur.ollama || {}) }, jobs: { ...(cur.jobs || {}) }, fallback: cur.fallback || "claude" };
  if (patch.ollama) {
    const o = patch.ollama;
    if (o.enabled !== undefined) next.ollama.enabled = o.enabled === true || o.enabled === "true";
    if (o.url !== undefined) {
      const url = String(o.url).trim().replace(/\/+$/, "");
      if (url && !ollamaHostAllowed(url)) throw new Error("the Ollama address must be on this machine or your local network (localhost, host.docker.internal, a Docker service name or a private IP)");
      next.ollama.url = url;
    }
    if (o.model !== undefined) {
      if (!OLLAMA_MODEL.test(String(o.model))) throw new Error("the default local model must be an Ollama model name such as qwen2.5:7b-instruct");
      next.ollama.model = String(o.model);
    }
    if (o.num_ctx !== undefined) next.ollama.num_ctx = Math.min(131072, Math.max(2048, Number(o.num_ctx) || 8192));
    if (o.timeout_s !== undefined) next.ollama.timeout_s = Math.min(1800, Math.max(10, Number(o.timeout_s) || 180));
  }
  for (const [job, j] of Object.entries(patch.jobs || {})) {
    if (!MODEL_JOBS.includes(job)) throw new Error(`unknown job ${job}; jobs are ${MODEL_JOBS.join(", ")}`);
    const cur2 = { ...(next.jobs[job] || {}) };
    if (j.provider !== undefined) {
      if (!["ollama", "claude"].includes(j.provider)) throw new Error("provider must be ollama or claude");
      cur2.provider = j.provider;
    }
    if (j.model !== undefined) {
      if (j.model !== "" && !OLLAMA_MODEL.test(String(j.model))) throw new Error(`model for ${job} must be an Ollama model name, or empty for the default`);
      cur2.model = String(j.model);
    }
    next.jobs[job] = cur2;
  }
  if (patch.fallback !== undefined) {
    if (!["claude", "wait"].includes(patch.fallback)) throw new Error("fallback must be claude or wait");
    next.fallback = patch.fallback;
  }
  next.updated_at = new Date().toISOString();
  writeJsonAtomic(modelsFile(), next);
  return readModelSettings();
}

// --- playbooks: reusable card recipes the team writes from your repeated requests ------------
//
// playbooks.json per project: { next, playbooks: [ { id: "PB-1", name, description, role,
// model, title, goal, success_criteria, labels, priority, variables: [{ name, label,
// default, required }], schedule: { cron, enabled } | null, status, source, evidence, ... } ] }.
// status: proposed (the drafter wrote it; waits for you) | active | dismissed | archived.
// source: self (drafted from repeated cards) | starter (from the built-in list) | you.
// A playbook is only a card template: running it adds a card, which then goes through the
// same planner, critics and policies as any other. Nothing in it runs as code.

export const PLAYBOOK_ID = /^PB-\d{1,6}$/;
export const PLAYBOOK_STATUSES = ["proposed", "active", "dismissed", "archived"];
const PLAYBOOK_VAR = /^[a-z][a-z0-9_]{0,30}$/;
const TEMPLATE_REF = /\{\{\s*([a-z][a-z0-9_]{0,30})\s*\}\}/g;

export const STARTER_PLAYBOOKS = {
  "flaky-tests": {
    name: "Hunt flaky tests",
    description: "Run the test suite several times, find tests that pass and fail without code changes, and fix the cause of each.",
    role: "worker",
    title: "Hunt flaky tests ({{runs}} runs)",
    goal: "Run the project's test suite {{runs}} times in a row on the base branch without changing code. List every test that both passed and failed. For each one, find the cause (timing, order, shared state, network, randomness) and fix it so it passes every time. Do not skip, disable or retry-wrap a test to make it pass.",
    success_criteria: "The suite passes {{runs}} times in a row. Each fixed test names its cause in the pull request description.",
    labels: ["playbook", "tests"],
    variables: [{ name: "runs", label: "How many runs", default: "10", required: true }],
    schedule: { cron: "41 2 * * 0", enabled: false },
  },
  coverage: {
    name: "Raise test coverage",
    description: "Add tests to the least-tested files changed recently, without changing behaviour.",
    role: "worker",
    title: "Raise coverage on recent changes (last {{days}} days)",
    goal: "Measure test coverage. Among files changed in the last {{days}} days, pick the least covered ones and add meaningful tests (behaviour, edge cases, errors), aiming for {{target}}% line coverage on each. Change no production behaviour; if a test exposes a bug, write it down in the pull request instead of fixing it here.",
    success_criteria: "Coverage of the chosen files is at or above {{target}}%, or the pull request explains why not. All tests pass.",
    labels: ["playbook", "tests"],
    variables: [{ name: "days", label: "Look back (days)", default: "30", required: true }, { name: "target", label: "Target line coverage %", default: "80", required: true }],
    schedule: { cron: "47 3 * * 0", enabled: false },
  },
  "security-sweep": {
    name: "Security sweep",
    description: "Audit dependencies for known vulnerabilities and the code for committed secrets; fix what is safe to fix.",
    role: "worker",
    title: "Security sweep",
    goal: "Run the dependency audit for each package manager in the project and look for committed secrets (keys, tokens, passwords) in the code and history. Upgrade vulnerable dependencies within their compatible range and run the tests. For each secret, report only the file and line, never the value, and open a card for rotating it. Do not change anything else.",
    success_criteria: "No high or critical vulnerabilities remain that a compatible upgrade fixes; the rest are listed with the reason. No secret value appears in any output.",
    labels: ["playbook", "security"],
    variables: [],
    schedule: { cron: "53 1 * * 1", enabled: false },
  },
};

export function readPlaybooks(cust, proj) {
  const r = readJsonOr(file(cust, proj, "playbooks.json"), {});
  return { next: Number(r.next) || 1, playbooks: Array.isArray(r.playbooks) ? r.playbooks : [] };
}

export function getPlaybook(cust, proj, id) {
  return readPlaybooks(cust, proj).playbooks.find((p) => p.id === id) || null;
}

function cleanPlaybook(input, prev = {}) {
  const pick = (k, d) => (input[k] !== undefined ? input[k] : prev[k] !== undefined ? prev[k] : d);
  const name = String(pick("name", "")).trim().slice(0, 80);
  if (!name) throw new Error("a playbook needs a name");
  const role = pick("role", "worker") || "worker";
  if (!ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(", ")}`);
  const model = pick("model", null) || null;
  if (model && !TIERS.includes(model)) throw new Error(`model must be one of ${TIERS.join(", ")}`);
  const title = String(pick("title", name)).trim().slice(0, 160) || name;
  const goal = String(pick("goal", "")).trim().slice(0, 6000);
  if (!goal) throw new Error("a playbook needs a goal: what the team should do each time");
  const vars = (Array.isArray(pick("variables", [])) ? pick("variables", []) : []).slice(0, 10).map((v) => {
    const n = String(v?.name || "").trim();
    if (!PLAYBOOK_VAR.test(n)) throw new Error(`variable name ${n || "(empty)"} must be lowercase letters, digits and _`);
    return { name: n, label: String(v.label || n).slice(0, 60), default: String(v.default ?? "").slice(0, 300), required: v.required !== false };
  });
  if (new Set(vars.map((v) => v.name)).size !== vars.length) throw new Error("variable names must be unique");
  const out = {
    name,
    description: String(pick("description", "")).trim().slice(0, 400),
    role,
    model,
    title,
    goal,
    success_criteria: String(pick("success_criteria", "")).trim().slice(0, 2000),
    labels: [...new Set((Array.isArray(pick("labels", [])) ? pick("labels", []) : String(pick("labels", "")).split(",")).map((s) => String(s).trim()).filter(Boolean).slice(0, 8))],
    priority: Math.min(5, Math.max(1, Number(pick("priority", 3)) || 3)),
    variables: vars,
  };
  const known = new Set(vars.map((v) => v.name));
  for (const text of [out.title, out.goal, out.success_criteria]) {
    for (const m of text.matchAll(TEMPLATE_REF)) if (!known.has(m[1])) throw new Error(`{{${m[1]}}} is used but not a variable of this playbook`);
  }
  const secrets = scanText([out.name, out.description, out.title, out.goal, out.success_criteria, ...vars.map((v) => v.default)].join("\n"));
  if (secrets.length) throw new Error(`a playbook never stores credentials (${describe(secrets)})`);
  const sch = pick("schedule", null);
  if (sch && sch.cron) {
    parseCron(String(sch.cron));
    out.schedule = { cron: String(sch.cron).trim(), enabled: sch.enabled === true || sch.enabled === "true" };
  } else out.schedule = null;
  return out;
}

export function addPlaybook(cust, proj, input = {}, { status = "active", source = "you", by = "user", evidence = null } = {}) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  if (!PLAYBOOK_STATUSES.includes(status)) throw new Error(`status must be one of ${PLAYBOOK_STATUSES.join(", ")}`);
  const clean = cleanPlaybook(input);
  let created;
  updateJson(file(cust, proj, "playbooks.json"), {}, (r) => {
    const cur = { next: Number(r.next) || 1, playbooks: Array.isArray(r.playbooks) ? r.playbooks : [] };
    const dup = cur.playbooks.find((p) => p.status !== "dismissed" && p.name.toLowerCase() === clean.name.toLowerCase());
    if (dup) throw new Error(`a playbook named "${clean.name}" already exists (${dup.id})`);
    const now = new Date().toISOString();
    created = { id: `PB-${cur.next}`, ...clean, status, source, by: authorOf(by), evidence, runs: 0, last_run_at: null, created_at: now, updated_at: now };
    if (input.starter) created.starter = String(input.starter);
    cur.playbooks.push(created);
    cur.next += 1;
    return cur;
  });
  syncPlaybookSchedule(cust, proj, created);
  return created;
}

export function updatePlaybook(cust, proj, id, patch = {}, { by = "user" } = {}) {
  let out;
  updateJson(file(cust, proj, "playbooks.json"), {}, (r) => {
    const list = Array.isArray(r.playbooks) ? r.playbooks : [];
    const pb = list.find((p) => p.id === id);
    if (!pb) throw new Error(`no such playbook ${id}`);
    const clean = cleanPlaybook(patch, pb);
    if (patch.name && list.some((p) => p.id !== id && p.status !== "dismissed" && p.name.toLowerCase() === clean.name.toLowerCase())) throw new Error(`a playbook named "${clean.name}" already exists`);
    Object.assign(pb, clean, { updated_at: new Date().toISOString(), edited_by: authorOf(by) });
    out = pb;
    return { ...r, playbooks: list };
  });
  syncPlaybookSchedule(cust, proj, out);
  return out;
}

/** keep (proposed -> active), dismiss, archive, restore. */
export function setPlaybookStatus(cust, proj, id, action, { by = "user", reason = null } = {}) {
  const to = { keep: "active", activate: "active", restore: "active", dismiss: "dismissed", archive: "archived" }[action];
  if (!to) throw new Error("action must be keep, dismiss, archive or restore");
  let out;
  updateJson(file(cust, proj, "playbooks.json"), {}, (r) => {
    const list = Array.isArray(r.playbooks) ? r.playbooks : [];
    const pb = list.find((p) => p.id === id);
    if (!pb) throw new Error(`no such playbook ${id}`);
    if (action === "keep" && pb.status !== "proposed") throw new Error(`${id} is ${pb.status}, not waiting for you`);
    pb.status = to;
    pb.updated_at = new Date().toISOString();
    pb.decided = { action, by: authorOf(by), at: pb.updated_at, reason };
    out = pb;
    return { ...r, playbooks: list };
  });
  syncPlaybookSchedule(cust, proj, out);
  return out;
}

export function adoptStarter(cust, proj, key, { by = "user" } = {}) {
  const s = STARTER_PLAYBOOKS[key];
  if (!s) throw new Error(`no starter playbook ${key}; starters are ${Object.keys(STARTER_PLAYBOOKS).join(", ")}`);
  return addPlaybook(cust, proj, { ...s, starter: key }, { status: "active", source: "starter", by });
}

/** The card a playbook makes with these values; throws on a missing required value. */
export function renderPlaybook(pb, vars = {}) {
  const values = {};
  for (const v of pb.variables || []) {
    const val = String(vars[v.name] ?? v.default ?? "").trim().slice(0, 300);
    if (!val && v.required) throw new Error(`${pb.id} needs a value for ${v.label || v.name}`);
    values[v.name] = val;
  }
  const secrets = scanText(Object.values(values).join("\n"));
  if (secrets.length) throw new Error(`a playbook value looks like a credential (${describe(secrets)})`);
  const fill = (t) => String(t || "").replace(TEMPLATE_REF, (_, n) => values[n] ?? "");
  return {
    title: fill(pb.title).slice(0, 200),
    goal: `${fill(pb.goal)}\n\nFrom playbook ${pb.id} "${pb.name}".`,
    success_criteria: fill(pb.success_criteria),
    role: pb.role,
    model: pb.model || null,
    priority: pb.priority || 3,
    labels: [...new Set(["playbook", ...(pb.labels || [])])],
    playbook: pb.id,
  };
}

/** Adds a card from an active playbook. */
export function runPlaybook(cust, proj, id, { vars = {}, column = "backlog", by = "user", initiator = "human" } = {}) {
  const pb = getPlaybook(cust, proj, id);
  if (!pb) throw new Error(`no such playbook ${id}`);
  if (pb.status !== "active") throw new Error(`${id} is ${pb.status}; only an active playbook can run`);
  const card = addCard(cust, proj, { ...renderPlaybook(pb, vars), column, initiator }, { by });
  updateJson(file(cust, proj, "playbooks.json"), {}, (r) => {
    const list = Array.isArray(r.playbooks) ? r.playbooks : [];
    const x = list.find((p) => p.id === id);
    if (x) {
      x.runs = (x.runs || 0) + 1;
      x.last_run_at = new Date().toISOString();
      x.last_card = card.id;
    }
    return { ...r, playbooks: list };
  });
  return card;
}

/**
 * Keeps one schedule per playbook in schedules.json (id P-<n>), enabled only while the
 * playbook is active and its schedule is on. The card it makes uses the default values.
 */
export function syncPlaybookSchedule(cust, proj, pb) {
  if (!pb) return null;
  const sid = `P-${pb.id.slice(3)}`;
  const want = pb.status === "active" && pb.schedule && pb.schedule.enabled;
  let template = null;
  if (want) {
    try {
      template = cardFields({ ...renderPlaybook(pb, {}), recurring: false });
    } catch (e) {
      throw new Error(`${pb.id} cannot be scheduled: ${e.message}`);
    }
  }
  let out = null;
  updateSchedules(cust, proj, (s) => {
    const i = s.schedules.findIndex((x) => x.id === sid);
    if (!want) {
      if (i >= 0) {
        s.schedules[i].enabled = false;
        s.schedules[i].paused_reason = pb.status === "active" ? "playbook schedule turned off" : `playbook ${pb.status}`;
        out = s.schedules[i];
      }
      return s;
    }
    const gap = minIntervalMinutes(pb.schedule.cron);
    if (gap < s.min_interval_minutes) throw new Error(`schedule fires every ${gap} minutes; this project's floor is ${s.min_interval_minutes}`);
    const enabledOthers = s.schedules.filter((x) => x.enabled && x.id !== sid).length;
    if (enabledOthers >= s.max_enabled) throw new Error(`this project already has ${enabledOthers} enabled schedules (max ${s.max_enabled})`);
    const base = i >= 0 ? s.schedules[i] : { id: sid, last_fired_at: null, consecutive_failures: 0, created: new Date().toISOString() };
    const changed = base.cron !== pb.schedule.cron || !base.enabled;
    const entry = { ...base, cron: pb.schedule.cron, enabled: true, paused_reason: null, card_template: template, playbook: pb.id };
    if (changed) entry.next_run_at = new Date(nextRun(pb.schedule.cron)).toISOString();
    if (i >= 0) s.schedules[i] = entry;
    else s.schedules.push(entry);
    out = entry;
    return s;
  });
  return out;
}

// --- looks and backgrounds ---------------------------------------------------------------

function looksFile() {
  return join(root(), "looks.json");
}

export function backgroundsDir() {
  return join(root(), "backgrounds");
}

/** Saved look overrides only: {agent: {body?, eyes?, accessory?, color?}}. */
export function readLooks() {
  const l = readJsonOr(looksFile(), null);
  return l && typeof l.agents === "object" && l.agents ? l.agents : {};
}

/** Merges a validated patch into one agent's look; `null` resets the agent to its default. */
export function setLook(agent, patch) {
  if (!isAgentName(agent)) throw new Error(`invalid agent name: ${agent}`);
  const clean = patch === null ? null : validateLook(patch);
  let saved = null;
  updateJson(looksFile(), {}, (l) => {
    const agents = { ...(l.agents || {}) };
    if (clean === null) delete agents[agent];
    else agents[agent] = { ...(agents[agent] || {}), ...clean };
    saved = agents[agent] || null;
    return { version: 1, agents };
  });
  return saved;
}

export function setCustomerBackground(cust, bg) {
  const c = getCustomer(cust);
  if (!c) throw new Error(`no such customer: ${cust}`);
  const clean = validateBackground(bg);
  writeJsonAtomic(join(customerDir(cust), "customer.json"), { ...c, background: clean });
  return clean;
}

export function setProjectBackground(cust, proj, bg) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  const clean = validateBackground(bg);
  updateJson(wsFile(), {}, (ws) => ({
    version: 1,
    customers: ws.customers || [],
    projects: (ws.projects || []).map((p) => (p.customer === cust && p.id === proj ? { ...p, background: clean } : p)),
  }));
  return clean;
}

/** The floor a project's runs are drawn on: the project's background, else the customer's. */
export function projectBackground(cust, proj) {
  return effectiveBackground(getCustomer(cust)?.background || null, getProject(cust, proj)?.background || null);
}

/** Absolute path of a background image, or null when the name is unsafe or the file is missing. */
export function backgroundImagePath(name) {
  try {
    return join(backgroundsDir(), backgroundImageName(name));
  } catch {
    return null;
  }
}

function backgroundFlags(flags) {
  if (flags.clear === "true") return null;
  return { preset: flags.preset, tint: flags.tint, image: flags.image };
}

export function setRoles(cust, proj, patch) {
  const roles = readRoles(cust, proj);
  const next = { ...roles, ...patch };
  if (patch.wip) next.wip = { ...roles.wip, ...patch.wip };
  if (patch.budget) next.budget = { ...roles.budget, ...patch.budget };
  for (const r of next.allowed_roles) if (!ROLES.includes(r)) throw new Error(`unknown role ${r}; allowed: ${ROLES.join(", ")}`);
  if (!TIERS.includes(next.model_cap)) throw new Error(`model_cap must be one of ${TIERS.join(", ")}`);
  if (!TELEMETRY.includes(next.telemetry)) throw new Error(`telemetry must be one of ${TELEMETRY.join(", ")}`);
  writeJsonAtomic(file(cust, proj, "roles.json"), next);
  return next;
}

function historyEntry(from, to, by, note) {
  const h = { ts: new Date().toISOString(), from, to, by };
  if (note) h.note = note;
  return h;
}

/** Validate and normalize card fields shared by cards, schedule templates and trigger templates. */
export function cardFields(input = {}) {
  const policy = {
    merge_policy: input.merge_policy || input.policy?.merge_policy || "none",
    allow_deploy: input.allow_deploy === true || input.allow_deploy === "true" || input.policy?.allow_deploy === true,
    stop_after: input.stop_after || input.policy?.stop_after || "none",
  };
  if (input.base_branch || input.policy?.base_branch) policy.base_branch = input.base_branch || input.policy.base_branch;
  if (!MERGE_POLICIES.includes(policy.merge_policy)) throw new Error(`merge_policy must be one of ${MERGE_POLICIES.join(", ")}`);
  const role = input.role || null;
  if (role && !ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(", ")} (bare noun, not the agent name)`);
  const model = input.model || null;
  if (model && !TIERS.includes(model)) throw new Error(`model must be one of ${TIERS.join(", ")}`);
  const telemetry = input.telemetry || null;
  if (telemetry && !TELEMETRY.includes(telemetry)) throw new Error(`telemetry must be one of ${TELEMETRY.join(", ")}`);
  const title = String(input.title || "").trim();
  if (!title) throw new Error("a card needs a title");
  const recurring = input.recurring === true || input.recurring === "true";
  const endsWhenMet = input.ends_when_met === undefined ? !recurring : input.ends_when_met === true || input.ends_when_met === "true";
  // open.bot refuses a goal that both repeats and ends when met; so do we.
  if (recurring && endsWhenMet) throw new Error("a card cannot be both recurring and ends_when_met");
  const priority = Math.min(5, Math.max(1, Number(input.priority) || 3));
  return {
    title,
    goal: String(input.goal || title),
    success_criteria: String(input.success_criteria || input.criteria || ""),
    role,
    model,
    priority,
    telemetry,
    policy,
    recurring,
    ends_when_met: endsWhenMet,
    labels: Array.isArray(input.labels) ? input.labels : String(input.labels || "").split(",").map((s) => s.trim()).filter(Boolean),
    depends_on: cardIdList(input.depends_on),
    playbook: input.playbook && PLAYBOOK_ID.test(String(input.playbook)) ? String(input.playbook) : null,
  };
}

function cardIdList(v) {
  const list = Array.isArray(v) ? v : String(v || "").split(",");
  const ids = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  for (const id of ids) if (!/^[A-Za-z0-9._@:-]+$/.test(id)) throw new Error(`invalid card id in depends_on: ${id}`);
  return ids;
}

function authorOf(by) {
  return AUTHORS.includes(by) ? by : "user";
}

// A role the project does not allow would make the planner write a task chunk-exec then
// blocks; refusing it at planning time tells the person (or persona) straight away.
function checkRoleAllowed(cust, proj, role) {
  if (!role) return;
  const allowed = readRoles(cust, proj).allowed_roles || ROLES;
  if (!allowed.includes(role)) throw new Error(`role ${role} is not allowed in ${cust}/${proj}; allowed: ${allowed.join(", ")}`);
}

// Dependencies must name cards on the same board and must not loop, or the dispatcher would
// wait forever on a card that waits on it.
function checkDependencies(board, id, deps) {
  for (const d of deps) {
    if (d === id) throw new Error(`${id} cannot depend on itself`);
    if (!board.cards.some((c) => c.id === d)) throw new Error(`depends_on names no card on this board: ${d}`);
  }
  const edges = new Map(board.cards.map((c) => [c.id, c.id === id ? deps : c.depends_on || []]));
  const seen = new Set();
  const reaches = (n) => {
    if (n === id) return true;
    if (seen.has(n)) return false;
    seen.add(n);
    return (edges.get(n) || []).some(reaches);
  };
  if (deps.some(reaches)) throw new Error(`depends_on would make a loop back to ${id}`);
}

/**
 * Everything a planner needs about one project in one read: the customer's limits, the
 * project's role policy, and every card with who it is assigned to and what it waits on.
 * The chat's product team reads this instead of four files.
 */
export function projectBrief(cust, proj) {
  const project = getProject(cust, proj);
  if (!project) throw new Error(`no such project: ${cust}/${proj}`);
  const customer = getCustomer(cust) || { id: cust };
  const roles = readRoles(cust, proj);
  const board = readBoard(cust, proj);
  const counts = Object.fromEntries(COLUMNS.map((c) => [c, board.cards.filter((x) => x.column === c).length]));
  return {
    customer: { id: cust, name: customer.name || cust, timezone: customer.timezone || null, allowed_hours: customer.allowed_hours || null, week_token_budget: customer.week_token_budget || null, conventions: customer.conventions || null },
    project: { id: proj, name: project.name || proj, path: project.path || null, base_branch: project.base_branch || null },
    roles: { allowed_roles: roles.allowed_roles, model_cap: roles.model_cap, wip: roles.wip },
    goals: effectiveGoals(cust, proj),
    counts,
    cards: board.cards.map((c) => ({
      id: c.id, title: c.title, column: c.column, role: c.role || null, model: c.model || null, priority: c.priority,
      depends_on: c.depends_on || [], waiting_on: waitingOn(board, c), labels: c.labels || [], ask: c.ask || null,
      success_criteria: c.success_criteria || "",
    })),
  };
}

/** Cards a card still waits on: its dependencies that are not done. */
export function waitingOn(board, card) {
  return (card.depends_on || []).filter((d) => board.cards.find((c) => c.id === d)?.column !== "done");
}

export function addCard(cust, proj, input = {}, { by = "user" } = {}) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  const fields = cardFields(input);
  if (by !== "dispatcher") checkRoleAllowed(cust, proj, fields.role);
  const column = input.column || "backlog";
  if (!HUMAN_COLUMNS.has(column) && by !== "dispatcher") throw new Error(`a new card starts in backlog, ready or blocked, not ${column}`);
  const initiator = input.initiator || "human";
  if (!INITIATORS.includes(initiator)) throw new Error(`initiator must be one of ${INITIATORS.join(", ")}`);
  let card;
  updateBoard(cust, proj, (board) => {
    const id = input.id || `C-${board.next_seq}`;
    if (!/^[A-Za-z0-9._@:-]+$/.test(id)) throw new Error(`invalid card id ${id}`);
    if (board.cards.some((c) => c.id === id)) {
      card = board.cards.find((c) => c.id === id);
      return board; // idempotent: a recurring firing materialized twice is one card
    }
    if (fields.depends_on.length) checkDependencies(board, id, fields.depends_on);
    if (!input.id) board.next_seq += 1;
    const now = new Date().toISOString();
    card = {
      id,
      ...fields,
      column,
      initiator,
      schedule_id: input.schedule_id || null,
      trigger_id: input.trigger_id || null,
      parent_card: input.parent_card || null,
      external: input.external && typeof input.external === "object" ? input.external : null,
      ask: null,
      notes: input.note ? [{ ts: now, by: authorOf(by), text: String(input.note) }] : [],
      run_ids: [],
      active_run_id: null,
      attempts: 0,
      created: now,
      updated: now,
      history: [historyEntry(null, column, authorOf(by), input.note)],
    };
    board.cards.push(card);
    return board;
  });
  return card;
}

export function getCard(cust, proj, id) {
  return readBoard(cust, proj).cards.find((c) => c.id === id) || null;
}

/**
 * Change a card's planning fields (title, goal, criteria, role, model, priority, labels,
 * depends_on). Only while the card is in backlog, ready or blocked: once a run owns it, the
 * goal.md it was launched with is the contract, and editing the card would make the board
 * disagree with what the run is doing. `role: null` unassigns.
 */
export function updateCard(cust, proj, id, patch = {}, { by = "user", note } = {}) {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  const unknown = keys.filter((k) => !PLANNING_FIELDS.includes(k));
  if (unknown.length) throw new Error(`cannot change ${unknown.join(", ")}; planning fields are ${PLANNING_FIELDS.join(", ")}`);
  if (!keys.length) throw new Error("nothing to change");
  let updated;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    if (!HUMAN_COLUMNS.has(card.column)) throw new Error(`${id} is ${card.column}; only backlog, ready and blocked cards can be replanned`);
    const merged = { ...card, policy: card.policy };
    for (const k of keys) merged[k] = patch[k] === "" ? null : patch[k];
    const f = cardFields(merged);
    if (keys.includes("role")) checkRoleAllowed(cust, proj, f.role);
    if (keys.includes("depends_on") && f.depends_on.length) checkDependencies(board, id, f.depends_on);
    const changes = [];
    for (const k of keys) {
      const before = JSON.stringify(card[k] ?? null);
      const after = JSON.stringify(f[k] ?? null);
      if (before === after) continue;
      card[k] = f[k];
      changes.push(changeText(k, f));
    }
    const now = new Date().toISOString();
    if (changes.length) card.history.push({ ts: now, from: card.column, to: card.column, by: authorOf(by), note: changes.join("; ") + (note ? `: ${note}` : "") });
    if (note) card.notes.push({ ts: now, by: authorOf(by), text: String(note) });
    card.updated = now;
    updated = card;
    return board;
  });
  return updated;
}

// How a planning change reads in the card's history (and in the world's speech bubbles).
function changeText(k, f) {
  if (k === "role") return f.role ? `assigned to ${f.role}` : "unassigned";
  if (k === "model") return f.model ? `model ${f.model}` : "default model";
  if (k === "priority") return `priority ${f.priority}`;
  if (k === "depends_on") return f.depends_on.length ? `after ${f.depends_on.join(", ")}` : "no dependencies";
  return `${k.replace(/_/g, " ")} changed`;
}

/** Move a card. People and chat: backlog/ready/blocked only, plus reopening done -> ready. */
export function moveCard(cust, proj, id, to, { by = "user", note, ask, patch } = {}) {
  if (!COLUMNS.includes(to)) throw new Error(`unknown column ${to}; columns: ${COLUMNS.join(", ")}`);
  let moved;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    const from = card.column;
    if (isQuestions(card) && by !== "dispatcher") throw new Error(`${id} is a todo for you: answer its questions or dismiss it`);
    if (by !== "dispatcher") {
      const reopen = from === "done" && to === "ready";
      if (!reopen && (!HUMAN_COLUMNS.has(to) || !HUMAN_COLUMNS.has(from))) {
        throw new Error(`only the dispatcher moves cards into or out of ${HUMAN_COLUMNS.has(to) ? from : to}; you may move among backlog, ready and blocked, or reopen a done card`);
      }
      if (reopen && !note) throw new Error("reopening a done card needs a note saying what is not done yet");
    }
    const now = new Date().toISOString();
    if (from !== to) card.history.push(historyEntry(from, to, authorOf(by), note));
    if (note) card.notes.push({ ts: now, by: authorOf(by), text: String(note) });
    card.column = to;
    card.ask = ask !== undefined ? ask : to === "needs_you" ? card.ask : null;
    if (patch) Object.assign(card, patch);
    // A reopened card runs again with the note as the thing still missing (open.bot keep-open).
    if (from === "done" && to === "ready" && by !== "dispatcher") {
      card.goal = `${card.goal}\n\nReopened ${now.slice(0, 10)}: ${note}`;
      card.active_run_id = null;
    }
    card.updated = now;
    moved = card;
    return board;
  });
  return moved;
}

// --- pull requests on cards ----------------------------------------------------------------
//
// The runner's pull request watcher (_prs.mjs) records the pull requests a card's runs opened,
// with their state and checks, so the board, Home and email can show them. `update_pr` asks the
// next run of the card to push to an existing pull request's branch instead of opening a new
// one (set when you send feedback on a pull request by email).

const PR_STATES = ["open", "closed", "merged"];
const PR_CHECKS = ["success", "failure", "pending", "none"];

function cleanPr(x) {
  const n = Number(x && x.number);
  if (!Number.isInteger(n) || n <= 0) throw new Error("a pull request needs a number");
  const branch = String(x.branch || "");
  if (branch && !BRANCH_RE.test(branch)) throw new Error("bad pull request branch");
  return {
    number: n,
    repository: String(x.repository || "").slice(0, 140),
    url: String(x.url || "").slice(0, 300),
    title: String(x.title || "").replace(/\s+/g, " ").slice(0, 160),
    branch,
    base: String(x.base || "").slice(0, 120),
    run_id: x.run_id ? String(x.run_id).slice(0, 120) : null,
    state: PR_STATES.includes(x.state) ? x.state : "open",
    draft: !!x.draft,
    checks: PR_CHECKS.includes(x.checks) ? x.checks : "none",
    failed_checks: (Array.isArray(x.failed_checks) ? x.failed_checks : []).map((c) => String(c).slice(0, 80)).slice(0, 10),
    head_sha: x.head_sha ? String(x.head_sha).slice(0, 64) : null,
    merged_at: x.merged_at || null,
    updated: x.updated || null,
  };
}

/** Record pull requests on a card, merged by number with what is already there. */
export function setCardPullRequests(cust, proj, id, prs) {
  const list = (Array.isArray(prs) ? prs : []).map(cleanPr);
  let out;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    const by = new Map((card.prs || []).map((x) => [x.number, x]));
    for (const x of list) by.set(x.number, { ...(by.get(x.number) || {}), ...x });
    card.prs = [...by.values()].sort((a, b) => a.number - b.number).slice(-10);
    // a merged or closed pull request can no longer be updated
    if (card.update_pr && list.some((x) => x.number === card.update_pr.number && x.state !== "open")) card.update_pr = null;
    out = card;
    return board;
  });
  return out;
}

/** Ask the card's next run to update an existing pull request (null clears it). */
export function setUpdatePr(cust, proj, id, pr) {
  const val = pr ? (({ number, branch, url, repository }) => ({ number, branch, url, repository }))(cleanPr(pr)) : null;
  if (val && !val.branch) throw new Error("updating a pull request needs its branch");
  let out;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    card.update_pr = val;
    card.updated = new Date().toISOString();
    out = card;
    return board;
  });
  return out;
}

/**
 * A note on a card in any column, without moving it: how an answer to a NEEDS YOU card (from
 * the console's Home or an email reply) is kept on the card while the dispatcher delivers it
 * to the run. Notes are capped so a chatty thread cannot grow board.json without bound.
 */
export function addCardNote(cust, proj, id, text, { by = "user" } = {}) {
  const body = String(text || "").trim().slice(0, 4000);
  if (!body) throw new Error("a note needs text");
  let out;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    const now = new Date().toISOString();
    card.notes = [...(card.notes || []), { ts: now, by: authorOf(by), text: body }].slice(-50);
    card.updated = now;
    out = card;
    return board;
  });
  return out;
}

// --- questions for you ---------------------------------------------------------------------
// A todo for you, not for an agent: the product owner's questions about a request and its
// orientation (what it would do and why), as a card in NEEDS YOU. It has no role and no run,
// so the dispatcher never starts it; it leaves NEEDS YOU when every question has an answer
// (or you tell the product owner to go with its suggestions), and the answers go back to the
// product owner, who then writes the backlog. Kept on the board so it shows wherever cards
// show: the board, Home, the office and the needs-you email.

export const MAX_QUESTIONS = 8;

function cleanQuestion(raw, i) {
  const q = typeof raw === "string" ? { q: raw } : raw && typeof raw === "object" ? raw : {};
  const text = String(q.q || q.question || "").trim().replace(/\s+/g, " ").slice(0, 400);
  if (!text) return null;
  const options = (Array.isArray(q.options) ? q.options : []).map((o) => String(o).trim().slice(0, 120)).filter(Boolean).slice(0, 5);
  return {
    id: `Q${i + 1}`,
    q: text,
    why: q.why ? String(q.why).trim().slice(0, 300) : null,
    options,
    suggested: q.suggested ? String(q.suggested).trim().slice(0, 300) : null,
    answer: null,
    assumed: false,
    answered_at: null,
    answered_by: null,
  };
}

export function isQuestions(card) {
  return !!card && card.kind === "questions";
}

/** The product owner asks you something: a questions card in NEEDS YOU. */
export function askOwner(cust, proj, input = {}, { by = "product-owner" } = {}) {
  if (!getProject(cust, proj)) throw new Error(`no such project: ${cust}/${proj}`);
  const questions = (Array.isArray(input.questions) ? input.questions : []).map(cleanQuestion).filter(Boolean).slice(0, MAX_QUESTIONS)
    .map((q, i) => ({ ...q, id: `Q${i + 1}` }));
  if (!questions.length) throw new Error("a todo for you needs at least one question");
  const title = String(input.title || "Questions from the Product Owner").trim().replace(/\s+/g, " ").slice(0, 120);
  const about = cardIdList(input.about);
  let card;
  updateBoard(cust, proj, (board) => {
    const id = `C-${board.next_seq}`;
    board.next_seq += 1;
    const now = new Date().toISOString();
    card = {
      id,
      kind: "questions",
      for: "you",
      title,
      goal: String(input.request || title).slice(0, 4000),
      success_criteria: "",
      role: null,
      model: null,
      priority: Math.min(5, Math.max(1, Number(input.priority) || 2)),
      telemetry: null,
      policy: { merge_policy: "none", allow_deploy: false, stop_after: "none" },
      recurring: false,
      ends_when_met: true,
      labels: ["questions"],
      depends_on: [],
      column: "needs_you",
      initiator: "human",
      schedule_id: null,
      trigger_id: null,
      parent_card: null,
      external: null,
      orientation: input.orientation ? String(input.orientation).trim().slice(0, 1500) : null,
      request: input.request ? String(input.request).slice(0, 4000) : null,
      about: about.filter((x) => board.cards.some((c) => c.id === x)),
      instruction: input.instruction ? String(input.instruction).slice(0, 60) : null,
      questions,
      ask: questionAsk(questions, authorOf(by)),
      notes: [],
      run_ids: [],
      active_run_id: null,
      attempts: 0,
      created: now,
      updated: now,
      history: [historyEntry(null, "needs_you", authorOf(by), `${questions.length} question(s) for you`)],
    };
    board.cards.push(card);
    return board;
  });
  return card;
}

function questionAsk(questions, by = "product-owner") {
  const open = questions.filter((q) => q.answer == null);
  const who = by === "project-manager" ? "Project Manager" : "Product Owner";
  if (!open.length) return null;
  return `${open.length} of ${questions.length} question(s) from the ${who}: ${open[0].q}`.slice(0, 300);
}

/**
 * Split free text into answers: "1. yes", "Q2: blue", "3) later" lines each answer that
 * question (a line without a number continues the one before); text with no numbers answers
 * the first question still open. Returns { Q1: "...", ... }.
 */
export function parseAnswers(card, text, { numberedOnly = false } = {}) {
  const qs = card?.questions || [];
  const body = String(text || "").replace(/\r/g, "").trim();
  if (!body) return {};
  const out = {};
  let cur = null;
  for (const line of body.split("\n")) {
    const m = line.match(/^\s*(?:q\s*)?(\d{1,2})\s*[.):\-]\s*(.*)$/i);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= qs.length) {
      cur = `Q${Number(m[1])}`;
      out[cur] = m[2].trim();
    } else if (cur) {
      out[cur] = `${out[cur]}\n${line}`.trim();
    }
  }
  if (Object.keys(out).length || numberedOnly) return out;
  const next = qs.find((q) => q.answer == null);
  return next ? { [next.id]: body } : {};
}

/**
 * Record answers on a questions card. `answers` is { Q1: "..." } (or free text, parsed with
 * parseAnswers). With `finish`, every question still open takes the product owner's own
 * suggestion, marked assumed. When nothing is left open the card moves to DONE and
 * `complete` is true: the caller hands the answers back to the product owner.
 */
export function answerQuestions(cust, proj, id, answers, { by = "user", finish = false } = {}) {
  let out;
  let complete = false;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    if (!isQuestions(card)) throw new Error(`${id} is not a questions card`);
    if (card.column !== "needs_you") throw new Error(`${id} is already answered`);
    // With finish, free text is "go with your suggestions", not an answer to the next question.
    const map = typeof answers === "string" ? parseAnswers(card, answers, { numberedOnly: finish }) : answers && typeof answers === "object" ? answers : {};
    const now = new Date().toISOString();
    let changed = 0;
    if (finish && typeof answers === "string" && answers.trim() && !Object.keys(map).length) {
      card.notes = [...(card.notes || []), { ts: now, by: authorOf(by), text: answers.trim().slice(0, 2000) }].slice(-50);
    }
    for (const [k, v] of Object.entries(map)) {
      const q = card.questions.find((x) => x.id === k);
      const text = String(v ?? "").trim().slice(0, 2000);
      if (!q || !text) continue;
      Object.assign(q, { answer: text, assumed: false, answered_at: now, answered_by: authorOf(by) });
      changed += 1;
    }
    if (finish) {
      for (const q of card.questions) {
        if (q.answer != null) continue;
        Object.assign(q, { answer: q.suggested || "No preference: your call.", assumed: true, answered_at: now, answered_by: authorOf(by) });
        changed += 1;
      }
    }
    if (!changed) throw new Error("no answer given: write an answer, or go with the product owner's suggestions");
    card.updated = now;
    if (card.questions.every((q) => q.answer != null)) {
      complete = true;
      card.history.push(historyEntry("needs_you", "done", authorOf(by), finish ? "answered; the rest go with the suggestions" : "all questions answered"));
      card.column = "done";
      card.ask = null;
    } else {
      card.ask = questionAsk(card.questions);
    }
    out = card;
    return board;
  });
  return { card: out, complete };
}

/** Put a questions card away without answering it (the request was dropped). */
export function dismissQuestions(cust, proj, id, { by = "user", note } = {}) {
  let out;
  updateBoard(cust, proj, (board) => {
    const card = board.cards.find((c) => c.id === id);
    if (!card) throw new Error(`no such card ${id}`);
    if (!isQuestions(card)) throw new Error(`${id} is not a questions card`);
    if (card.column !== "needs_you") throw new Error(`${id} is already ${card.column}`);
    const now = new Date().toISOString();
    const text = note ? String(note).slice(0, 300) : "dismissed without answers";
    card.history.push(historyEntry("needs_you", "done", authorOf(by), text));
    card.notes.push({ ts: now, by: authorOf(by), text });
    card.column = "done";
    card.ask = null;
    card.dismissed = true;
    card.updated = now;
    out = card;
    return board;
  });
  return out;
}

/** The questions and their answers as text, for the product owner and for emails. */
export function questionsText(card, { answers = true } = {}) {
  const lines = [];
  for (const [i, q] of (card.questions || []).entries()) {
    lines.push(`${i + 1}. ${q.q}`);
    if (q.why) lines.push(`   Why it matters: ${q.why}`);
    if (q.options?.length) lines.push(`   Options: ${q.options.join(" | ")}`);
    if (q.suggested) lines.push(`   Suggested: ${q.suggested}`);
    if (answers && q.answer != null) lines.push(`   Answer${q.assumed ? " (went with the suggestion)" : ""}: ${q.answer}`);
  }
  return lines.join("\n");
}

// --- schedules and triggers -------------------------------------------------------------

export function addSchedule(cust, proj, input) {
  const cron = String(input.cron || "").trim();
  parseCron(cron);
  const template = cardFields({ ...input, recurring: input.recurring ?? false });
  let created;
  updateSchedules(cust, proj, (s) => {
    const gap = minIntervalMinutes(cron);
    if (gap < s.min_interval_minutes) throw new Error(`schedule fires every ${gap} minutes; this project's floor is ${s.min_interval_minutes}`);
    const enabled = s.schedules.filter((x) => x.enabled).length;
    if (enabled >= s.max_enabled) throw new Error(`this project already has ${enabled} enabled schedules (max ${s.max_enabled})`);
    const id = `S-${s.schedules.length + 1}`;
    created = {
      id, cron, enabled: true, card_template: template,
      next_run_at: new Date(nextRun(cron)).toISOString(), last_fired_at: null,
      consecutive_failures: 0, paused_reason: null, created: new Date().toISOString(),
    };
    s.schedules.push(created);
    return s;
  });
  return created;
}

export function setScheduleEnabled(cust, proj, id, enabled, reason = null) {
  let out;
  updateSchedules(cust, proj, (s) => {
    const sch = s.schedules.find((x) => x.id === id);
    if (!sch) throw new Error(`no such schedule ${id}`);
    sch.enabled = enabled;
    sch.paused_reason = enabled ? null : reason;
    if (enabled) {
      sch.consecutive_failures = 0;
      sch.next_run_at = new Date(nextRun(sch.cron)).toISOString();
    }
    out = sch;
    return s;
  });
  return out;
}

export function hashSecret(secret) {
  return createHash("sha256").update(String(secret)).digest("hex");
}

export function addTrigger(cust, proj, input) {
  const kind = input.kind || "webhook";
  if (!["webhook", "github"].includes(kind)) throw new Error("trigger kind must be webhook or github");
  const template = cardFields(input);
  const secret = kind === "webhook" ? randomBytes(32).toString("base64url") : null;
  let created;
  updateSchedules(cust, proj, (s) => {
    const id = `T-${s.triggers.length + 1}`;
    created = {
      id, kind, enabled: true, card_template: template,
      repository: input.repository || null,
      events: String(input.events || (kind === "github" ? "pull_request.opened" : "")).split(",").map((x) => x.trim()).filter(Boolean),
      secret_sha256: secret ? hashSecret(secret) : null,
      last_seen: null, created: new Date().toISOString(),
    };
    if (kind === "github" && !/^[\w.-]+\/[\w.-]+$/.test(created.repository || "")) throw new Error("a github trigger needs --repository owner/name");
    s.triggers.push(created);
    return s;
  });
  return { ...created, secret };
}

// --- goal.md rendering ---------------------------------------------------------------------

/**
 * Render a card into the goal.md the /albert skill reads. Policy precedence: project roles,
 * then the card, then the initiator rule: a run nobody typed (schedule or event) never merges
 * or deploys unless the project explicitly relaxes that (open.bot's `initiator` in policy).
 */
/**
 * The policy a card's run gets: the card's own, then the project's merge mode (humans merge,
 * merge on sign-off, or leave it to the card), then the initiator rule.
 */
export function cardPolicy(card, { roles, goals } = {}) {
  const r = roles || DEFAULT_ROLES;
  const policy = { ...card.policy };
  const dlv = goals?.delivery || DEFAULT_DELIVERY;
  if (dlv.merge === "human") policy.merge_policy = "none";
  else if (dlv.merge === "auto_on_signoff") policy.merge_policy = "auto_on_signoff";
  const unattended = card.initiator && card.initiator !== "human";
  if (unattended && !r.relax_for_schedule) {
    policy.merge_policy = "none";
    policy.allow_deploy = false;
  }
  return policy;
}

export function renderGoalMd(card, { customer, project, roles, goals = null, memory = null, now = new Date() }) {
  const r = roles || DEFAULT_ROLES;
  const g = goals || { goals: [], rules: [], delivery: { ...DEFAULT_DELIVERY } };
  const dlv = g.delivery || DEFAULT_DELIVERY;
  const policy = cardPolicy(card, { roles: r, goals: g });
  const wallHours = Number(r.budget?.wall_hours_per_run) || 24;
  const telemetry = card.telemetry || r.telemetry || "summaries";
  const baseBranch = (dlv.require_pr && dlv.base_branch) || policy.base_branch || project?.base_branch || dlv.base_branch || null;
  const lines = [
    `# Goal: ${card.title}`,
    "",
    card.goal,
    "",
    "## Acceptance criteria",
    card.success_criteria || "- The goal above is met and every task's verify passes.",
    "",
    "## Policy",
    "profile: dev",
    `allow_deploy: ${policy.allow_deploy ? "true" : "false"}`,
    `merge_policy: ${policy.merge_policy}`,
    `stop_after: ${policy.stop_after || "none"}`,
  ];
  if (baseBranch) lines.push(`base_branch: ${baseBranch}`);
  if (dlv.require_pr) lines.push("require_pr: true");
  if ((dlv.protected_branches || []).length) lines.push(`protected_branches: ${dlv.protected_branches.join(", ")}`);
  lines.push(
    `telemetry: ${telemetry}`,
    `initiator: ${card.initiator || "human"}`,
    "",
    "## Budget",
    `max_iterations: ${r.budget?.max_iterations_per_run ?? 30}`,
    `max_tokens: ${r.budget?.max_tokens_per_run ?? 3000000}`,
    `wall_deadline: ${new Date(now.getTime() + wallHours * 3600000).toISOString()}`,
    "",
    "## Roles",
    `allowed_roles: ${(r.allowed_roles || ROLES).join(", ")}`,
    `model_cap: ${r.model_cap || "opus"}`,
  );
  if (card.model) lines.push(`preferred_model: ${card.model}`);
  if (card.role) lines.push(`preferred_role: ${card.role}`);
  if ((card.depends_on || []).length) lines.push(`builds_on: ${card.depends_on.join(", ")} (done cards on this board; their merged work is the starting point)`);
  // rules marked `check` are reviewed on every task, as explicit criteria (commas would split them)
  const ruleGates = (g.rules || []).filter((x) => x.check).map((x) => x.text.replace(/,/g, ";"));
  const gates = [...(r.extra_gates || []), ...ruleGates];
  if (gates.length) lines.push(`extra_gates: ${gates.join(", ")}`);
  if ((r.tool_denylist || []).length) lines.push(`tool_denylist: ${r.tool_denylist.join(", ")}`);
  if ((g.goals || []).length) {
    lines.push("", "## Goals", "What this work is for. Prefer the approach that serves them; never trade a rule for a goal.");
    for (const x of g.goals) lines.push(`- ${x.text}${x.target ? ` (target: ${x.target})` : ""}`);
  }
  if ((g.rules || []).length || dlv.require_pr) {
    lines.push("", "## Rules", "Hard constraints on every task. A diff that breaks one is a FAIL, whatever else it does.");
    if (dlv.require_pr && baseBranch) lines.push(`- All code reaches ${baseBranch} through a pull request against ${baseBranch}; never push to ${(dlv.protected_branches || [baseBranch]).join(", ")} directly.`);
    if (policy.merge_policy === "none" && dlv.merge === "human") lines.push("- Pull requests are merged by a person, never by the run.");
    for (const x of g.rules || []) lines.push(`- ${x.text}${x.check ? " [checked on every task]" : ""}`);
  }
  if (card.update_pr && card.update_pr.branch) {
    const u = card.update_pr;
    lines.push("", "## Pull request to update",
      `pr_number: ${u.number}`,
      `pr_branch: ${u.branch}`,
      ...(u.url ? [`pr_url: ${u.url}`] : []),
      `Work on ${u.branch}: fetch it and commit there, then push to it. Do not open a new pull request; reply on #${u.number} with what changed. The feedback to address is in the card's notes and at the end of the goal.`);
  }
  if (memory && memory.text) {
    lines.push("", "## Project memory",
      "What the team has learned about this project. Follow it unless the code shows it is out of date; then say so in your report so it can be corrected.",
      memory.text);
  }
  if (customer?.conventions) lines.push("", "## Customer conventions", customer.conventions);
  lines.push(
    "",
    "## Card",
    `customer: ${customer?.id || project?.customer || ""}`,
    `project: ${project?.id || ""}`,
    `card: ${card.id}`,
    "",
  );
  return lines.join("\n");
}

export function newRunId(project, card, now = new Date()) {
  const date = now.toISOString().slice(0, 10);
  const stamp = now.toISOString().slice(11, 19).replace(/:/g, "");
  return `${slug(project.id)}-${slug(card.id)}-${date}-${stamp}`.replace(/--+/g, "-");
}

// --- demo --------------------------------------------------------------------------------

export function initDemo() {
  addCustomer("acme", { name: "Acme Retail", allowedHours: "07:00-23:00", days: "1-5", weekTokens: 20000000, conventions: "Branch off develop. Conventional commits. No new runtime dependencies without a note." });
  addProject("acme", "store", { path: "acme-store", name: "acme-store", baseBranch: "develop" });
  setRoles("acme", "store", { allowed_roles: ["worker", "designer", "devops"], model_cap: "sonnet", extra_gates: ["security-reviewer"], telemetry: "narrated" });
  addCard("acme", "store", { title: "Add pagination to the orders API", goal: "Paginate GET /orders with cursor and limit, default 50.", criteria: "- cursor and limit are honoured\n- tests cover the last page and an empty page", role: "worker", model: "sonnet", priority: 2, column: "ready", labels: "api" });
  addCard("acme", "store", { title: "Empty state for the order history page", goal: "Show a friendly empty state with a link to the catalogue.", role: "designer", priority: 3, column: "backlog", labels: "ui" });
  addCard("acme", "store", { title: "Rotate the staging database password", goal: "Rotate and update the secret store.", role: "devops", priority: 4, column: "blocked", note: "Needs a human: allow_deploy is off for this project" });
  addSchedule("acme", "store", { cron: "30 7 * * 1-5", title: "Nightly regression sweep", goal: "Pull develop, run the full test suite, open a PR for lint autofixes, file regressions as backlog cards.", role: "worker", model: "haiku", recurring: true, ends_when_met: false });
  addCustomer("globex", { name: "Globex", weekTokens: 8000000 });
  addProject("globex", "site", { path: "globex-site", name: "globex-site" });
  addCard("globex", "site", { title: "Fix the hero layout at 390px", goal: "The hero CTA overflows at narrow widths.", role: "designer", priority: 1, column: "ready", labels: "ui,mobile" });
  // One customer floor inherited by its project, one customer overridden by its project.
  setCustomerBackground("acme", { preset: "office", tint: "#f5b300" });
  setCustomerBackground("globex", { preset: "night" });
  setProjectBackground("globex", "site", { preset: "garden", tint: "#2ed67a" });
  return loadWorkspace();
}

// --- CLI ---------------------------------------------------------------------------------

const HELP = `usage: node _workspace.mjs <command> ...
  customer add <id> [--name N] [--timezone TZ] [--allowed-hours 07:00-23:00] [--days 1-5] [--week-tokens N] [--conventions TEXT]
  customer list
  project add <cust> <id> --path P [--name N] [--platform linux|windows] [--base-branch B]
  project list [<cust>]
  project brief <cust> <proj>                         customer limits, role policy and every card, for planning
  roles get <cust> <proj>
  roles set <cust> <proj> --json '{"model_cap":"sonnet"}'
  card add <cust> <proj> --title T [--goal G] [--criteria C] [--role R] [--model M] [--priority 1-5]
           [--column backlog|ready|blocked] [--merge-policy none|auto_on_signoff] [--allow-deploy true]
           [--stop-after X] [--base-branch B] [--labels a,b] [--telemetry summaries|narrated|verbose] [--note N]
  card update <cust> <proj> <card-id> --json '{"role":"worker","priority":2,"depends_on":["C-3"]}' [--note N] [--by B]
           planning fields only, and only in backlog, ready or blocked; "role": null unassigns
  card move <cust> <proj> <card-id> <column> [--note N] [--by user|chat|product-owner|project-manager]
  card ask <cust> <proj> --json '{"title":..,"orientation":..,"questions":[{"q":..,"why":..,"options":[..],"suggested":..}]}'
                                           a todo for you: questions in NEEDS YOU (product owner)
  card answer <cust> <proj> <card-id> (--json '{"Q1":".."}' | --text "1. .. 2. ..") [--finish]
                                           answer a questions card; --finish takes the suggestions
  card dismiss <cust> <proj> <card-id> [--note N]
  card reopen <cust> <proj> <card-id> --note N
  card get <cust> <proj> <card-id>
  card list <cust> <proj> [--column C]
  card goal <cust> <proj> <card-id>                 print the goal.md this card would run with
  schedule add <cust> <proj> --cron "30 7 * * 1-5" --title T [card fields]
  (card add, schedule add and trigger add also take --json '{"title":...}' instead of fields)
  schedule pause|resume <cust> <proj> <schedule-id>
  schedule list <cust> <proj>
  trigger add <cust> <proj> --kind webhook|github [--repository o/r] [--events pull_request.opened] --title T [card fields]
  board <cust> <proj>
  customer background <cust> [--preset grid|office|blueprint|night|garden|dots|plain] [--tint #rrggbb] [--image file.png] | --clear
  project background <cust> <proj> [same flags]        the project's floor wins over the customer's
  look get [<agent>]
  look set <agent> [--body B] [--eyes E] [--accessory A] [--color C] [--style soft|flat]    see _looks.mjs
  look reset <agent>
  goals get <cust> [<proj>]                      stored goals; with a project, also --effective
  goals set <cust> [<proj>] [--goal TEXT]... [--rule TEXT]... [--check-rule TEXT]... [--base-branch B]
            [--merge card|human|auto_on_signoff] [--require-pr true|false] [--protect B1,B2] [--clear]
  spend set <cust> [<proj>] [--pause "reason"] [--resume] [--week-tokens N] [--week-cost USD]   budgets and pause; empty value clears
  integration get <cust> <proj>
  integration set <cust> <proj> github [--repository owner/name] [--labels albert] [--enabled true] [--write_back true] [--close_on_done false]
  integration set <cust> <proj> clickup [--list_id ID] [--tags albert] [--enabled true] [--write_back true] [--done_status complete]
  integration set <cust> <proj> wiki [--enabled true] [--workspace_id ID] [--doc_id ID] [--parent_page_id ID] [--assets_task_id ID]
  integration sync <cust> <proj>                         ask the runner to sync now (tokens come from its GH_TOKEN, CLICKUP_TOKEN)
  memory list <cust> [<proj>] [--status active|proposed|retired]
  memory add <cust> [<proj>] --kind architecture|convention|decision|pitfall|command|glossary --text T [--evidence E] [--pin]
  memory set <cust> [<proj>] <M-n> [--kind K] [--text T] [--evidence E] [--pin true|false]
  memory keep|drop <cust> [<proj>] <M-n> [--text edited]    decide on a proposed entry
  memory retire|forget <cust> [<proj>] <M-n>               retire keeps it in the file; forget removes it
  memory settings <cust> <proj> [--budget-tokens 2000] [--auto-accept command,glossary]
  memory preview <cust> <proj> [--json]                    what a run of the project gets
  init-demo`;

const REPEATABLE = new Set(["goal", "rule", "check_rule"]);

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2).replace(/-/g, "_");
      const next = argv[i + 1];
      const val = next === undefined || next.startsWith("--") ? "true" : argv[++i];
      // goals and rules may be given more than once
      if (REPEATABLE.has(key)) flags[key] = [...(flags[key] || []), val];
      else flags[key] = val;
    } else pos.push(a);
  }
  return { pos, flags };
}

// --json carries every card field in one argument. Callers that relay text from people or
// chat use it, because a title like "--goal x" passed as its own argv entry would otherwise
// be parsed as a flag.
function cardInput(flags) {
  if (flags.json) {
    const j = JSON.parse(flags.json);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("--json must be an object");
    return j;
  }
  return {
    title: flags.title, goal: flags.goal, criteria: flags.criteria, role: flags.role, model: flags.model, depends_on: flags.depends_on,
    priority: flags.priority, column: flags.column, merge_policy: flags.merge_policy, allow_deploy: flags.allow_deploy,
    stop_after: flags.stop_after, base_branch: flags.base_branch, labels: flags.labels, telemetry: flags.telemetry,
    note: flags.note, recurring: flags.recurring, ends_when_met: flags.ends_when_met, cron: flags.cron,
    kind: flags.kind, repository: flags.repository, events: flags.events,
  };
}

// The CLI never acts as the dispatcher: that author bypasses the column rules.
function cliAuthor(by) {
  return AUTHORS.includes(by) && by !== "dispatcher" ? by : "user";
}

export function cli(argv, out = (o) => process.stdout.write((typeof o === "string" ? o : JSON.stringify(o, null, 2)) + "\n")) {
  const [noun, verb, ...rest] = argv;
  const { pos, flags } = parseArgs(rest);
  const need = (n) => {
    if (pos.length < n) throw new Error(HELP);
  };
  switch (`${noun} ${verb || ""}`.trim()) {
    case "customer add": need(1); return out(addCustomer(pos[0], { name: flags.name, timezone: flags.timezone, allowedHours: flags.allowed_hours, days: flags.days, weekTokens: flags.week_tokens, conventions: flags.conventions }));
    case "customer list": return out(loadWorkspace().customers);
    case "project add": need(2); return out(addProject(pos[0], pos[1], { path: flags.path, name: flags.name, platform: flags.platform, baseBranch: flags.base_branch }));
    case "project brief": need(2); return out(projectBrief(pos[0], pos[1]));
    case "project list": return out(loadWorkspace().projects.filter((p) => !pos[0] || p.customer === pos[0]));
    case "roles get": need(2); return out(readRoles(pos[0], pos[1]));
    case "roles set": need(2); return out(setRoles(pos[0], pos[1], JSON.parse(flags.json || "{}")));
    case "card add": need(2); return out(addCard(pos[0], pos[1], cardInput(flags), { by: cliAuthor(flags.by) }));
    case "card update": need(3); return out(updateCard(pos[0], pos[1], pos[2], JSON.parse(flags.json || "{}"), { by: cliAuthor(flags.by), note: flags.note }));
    case "card move": need(4); return out(moveCard(pos[0], pos[1], pos[2], pos[3], { by: cliAuthor(flags.by), note: flags.note }));
    case "card reopen": need(3); return out(moveCard(pos[0], pos[1], pos[2], "ready", { by: cliAuthor(flags.by), note: flags.note }));
    case "card ask": need(2); return out(askOwner(pos[0], pos[1], JSON.parse(flags.json || "{}"), { by: cliAuthor(flags.by || "product-owner") }));
    case "card answer": need(3); return out(answerQuestions(pos[0], pos[1], pos[2], flags.json ? JSON.parse(flags.json) : String(flags.text || ""), { by: cliAuthor(flags.by), finish: flags.finish === "true" }));
    case "card dismiss": need(3); return out(dismissQuestions(pos[0], pos[1], pos[2], { by: cliAuthor(flags.by), note: flags.note }));
    case "card get": need(3); return out(getCard(pos[0], pos[1], pos[2]) || {});
    case "card list": need(2); return out(readBoard(pos[0], pos[1]).cards.filter((c) => !flags.column || c.column === flags.column));
    case "card goal": {
      need(3);
      const card = getCard(pos[0], pos[1], pos[2]);
      if (!card) throw new Error(`no such card ${pos[2]}`);
      return out(renderGoalMd(card, { customer: getCustomer(pos[0]), project: getProject(pos[0], pos[1]), roles: readRoles(pos[0], pos[1]), goals: effectiveGoals(pos[0], pos[1]), memory: memoryBlock(pos[0], pos[1]) }));
    }
    case "schedule add": need(2); return out(addSchedule(pos[0], pos[1], cardInput(flags)));
    case "schedule pause": need(3); return out(setScheduleEnabled(pos[0], pos[1], pos[2], false, flags.reason || "paused by user"));
    case "schedule resume": need(3); return out(setScheduleEnabled(pos[0], pos[1], pos[2], true));
    case "schedule list": need(2); return out(readSchedules(pos[0], pos[1]));
    case "trigger add": need(2); return out(addTrigger(pos[0], pos[1], cardInput(flags)));
    case "board": {
      const [c, p] = [verb, pos[0]];
      if (!c || !p) throw new Error(HELP);
      return out(readBoard(c, p));
    }
    case "customer background": need(1); return out(setCustomerBackground(pos[0], backgroundFlags(flags)));
    case "project background": need(2); return out(setProjectBackground(pos[0], pos[1], backgroundFlags(flags)));
    case "look get": return out(pos[0] ? readLooks()[pos[0]] || null : readLooks());
    case "look set": need(1); return out(setLook(pos[0], { ...(flags.body ? { body: flags.body } : {}), ...(flags.eyes ? { eyes: flags.eyes } : {}), ...(flags.accessory ? { accessory: flags.accessory } : {}), ...(flags.color ? { color: flags.color } : {}), ...(flags.style ? { style: flags.style } : {}) }));
    case "look reset": need(1); return out(setLook(pos[0], null));
    case "goals get": {
      need(1);
      if (pos[1] && flags.effective) return out(effectiveGoals(pos[0], pos[1]));
      return out(readGoals(pos[0], pos[1] || null));
    }
    case "goals set": {
      need(1);
      const cur = flags.clear ? { goals: [], rules: [], delivery: {} } : readGoals(pos[0], pos[1] || null);
      const many = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
      const next = {
        goals: [...cur.goals, ...many(flags.goal).map((text) => ({ text: String(text) }))],
        rules: [...cur.rules, ...many(flags.rule).map((text) => ({ text: String(text) })), ...many(flags.check_rule).map((text) => ({ text: String(text), check: true }))],
        delivery: { ...cur.delivery },
      };
      if (flags.base_branch !== undefined) next.delivery.base_branch = flags.base_branch;
      if (flags.merge !== undefined) next.delivery.merge = flags.merge;
      if (flags.require_pr !== undefined) next.delivery.require_pr = flags.require_pr;
      if (flags.protect !== undefined) next.delivery.protected_branches = flags.protect;
      return out(setGoals(pos[0], pos[1] || null, next));
    }
    case "spend set": {
      need(1);
      const patch = {};
      if (flags.pause !== undefined) Object.assign(patch, { paused: true, paused_reason: flags.pause === "true" ? "paused by user" : String(flags.pause) });
      if (flags.resume !== undefined) patch.paused = false;
      if (flags.week_tokens !== undefined) patch.week_token_budget = flags.week_tokens;
      if (flags.week_cost !== undefined) patch.week_cost_budget = flags.week_cost;
      return out(setSpendControls(pos[0], pos[1] || null, patch));
    }
    case "integration get": need(2); return out(readIntegrations(pos[0], pos[1]));
    case "integration set": {
      need(3);
      const patch = {};
      for (const k of ["repository", "labels", "import", "write_back", "close_on_done", "enabled", "list_id", "tags", "done_status", "provider", "workspace_id", "doc_id", "parent_page_id", "assets_task_id"]) if (flags[k] !== undefined) patch[k] = flags[k];
      return out(setIntegration(pos[0], pos[1], pos[2], patch));
    }
    case "integration sync": need(2); return out(requestSync(pos[0], pos[1]));
    case "memory list": case "memory add": case "memory set": case "memory retire": case "memory forget":
    case "memory keep": case "memory drop": case "memory preview": case "memory settings": {
      // <cust> [<proj>] [<entry-id>]: an entry id looks like M-12, anything else is the project
      need(1);
      const cust = pos[0];
      const proj = pos[1] && !/^M-\d+$/.test(pos[1]) ? pos[1] : null;
      const id = pos.find((x, i) => i > 0 && /^M-\d+$/.test(x));
      const needId = () => {
        if (!id) throw new Error(`memory ${verb} needs an entry id such as M-3`);
      };
      if (verb === "list") {
        const m = readMemory(cust, proj);
        return out(flags.status ? { ...m, entries: m.entries.filter((e) => e.status === flags.status) } : m);
      }
      if (verb === "add") return out(addMemory(cust, proj, { kind: flags.kind, text: flags.text, evidence: flags.evidence, pinned: flags.pin }, { by: cliAuthor(flags.by) }));
      if (verb === "set") {
        needId();
        const patch = {};
        for (const k of ["kind", "text", "evidence", "status"]) if (flags[k] !== undefined) patch[k] = flags[k];
        if (flags.pin !== undefined) patch.pinned = flags.pin;
        return out(updateMemory(cust, proj, id, patch));
      }
      if (verb === "retire") { needId(); return out(updateMemory(cust, proj, id, { status: "retired" })); }
      if (verb === "forget") { needId(); return out(forgetMemory(cust, proj, id)); }
      if (verb === "keep" || verb === "drop") { needId(); return out(decideMemory(cust, proj, id, verb, { text: flags.text, kind: flags.kind })); }
      if (verb === "settings") {
        const patch = {};
        if (flags.budget_tokens !== undefined) patch.budget_tokens = flags.budget_tokens;
        if (flags.auto_accept !== undefined) patch.auto_accept = flags.auto_accept === "true" ? [] : flags.auto_accept;
        return out(Object.keys(patch).length ? setMemorySettings(cust, proj, patch) : readMemory(cust, proj).settings);
      }
      if (!proj) throw new Error("memory preview needs a project: memory preview <cust> <proj>");
      const block = memoryBlock(cust, proj);
      return out(flags.json ? block : `## Project memory (${block.entries.length} entries, ${block.tokens} of ${block.budget} tokens${block.left_out ? `, ${block.left_out} left out` : ""}, ${block.hash || "empty"})\n${block.text}`);
    }
    case "init-demo": return out(initDemo());
    default:
      throw new Error(HELP);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    cli(process.argv.slice(2));
    process.exit(0);
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}

export { isDir };
