// Albert Console backend. Read-only monitor over the /albert run store, plus the Kanban
// workspace (customers, projects, boards) and run traces.
// Zero dependencies by design: node: builtins only, bound to 127.0.0.1 unless --host says
// otherwise (the Docker image binds 0.0.0.0 inside its container; compose publishes the port on
// the host's loopback only).
//
// The run store is never written from here. The only write path is the Kanban board, and only
// with --allow-board-writes: adding cards and moving them among the human columns (backlog,
// ready, blocked, reopen done). Those requests must carry `X-Albert-Board: 1`, a custom header
// a cross-site page cannot send without a CORS preflight this server never answers, so another
// tab in your browser cannot drive the board.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildUsage, snapshotUsage } from './lib/usage-adapter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- CLI args ----------
const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
// --port 0 asks the OS for a free port (tests); the port actually bound is printed on start.
const PORT_ARG = Number(argValue('--port', '4400'));
const PORT = Number.isInteger(PORT_ARG) && PORT_ARG >= 0 ? PORT_ARG : 4400;
// The run store: --store, else ALBERT_STORE_ROOT, else the installer's default outside .claude
// (%LOCALAPPDATA%\Albert\agent-runs on Windows) when it exists, else the pre-3.1 location.
function defaultStoreRoot() {
  if (process.env.ALBERT_STORE_ROOT) return process.env.ALBERT_STORE_ROOT;
  const local = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Albert', 'agent-runs') : null;
  if (local && fs.existsSync(local)) return local;
  return path.join(os.homedir(), '.claude', 'agent-runs');
}
const STORE_ROOT = path.resolve(argValue('--store', defaultStoreRoot()));
const AGENTS_DIR = path.resolve(argValue('--agents', path.join(os.homedir(), '.claude', 'agents')));
const PROJECTS_ROOT = path.resolve(argValue('--projects', path.join(os.homedir(), '.claude', 'projects')));
const HOST = argValue('--host', '127.0.0.1');
const PUBLIC_DIR = path.join(__dirname, 'public');
// The Godot world view: a static web export. Absent is fine; the WORLD tab says how to build it.
const WORLD_DIR = path.resolve(argValue('--world', path.join(__dirname, 'world')));
// Workspace (customers, projects, boards) and the runtime modules that own its rules. The
// installer puts the runtime in the store folder; from a repo checkout it is ../harness/runtime.
const WORKSPACE_ROOT = path.resolve(argValue('--workspace', process.env.ALBERT_WORKSPACE_ROOT || path.join(path.dirname(STORE_ROOT), 'albert-workspace')));
// The installed copy in the store wins, but only when it is the current set: a store installed
// by 2.0 has _workspace.mjs without _looks.mjs, and mixing its modules with this console's
// expectations would fail at the first looks or floor request.
const STORE_RUNTIME_OK = ['_brand.mjs', '_office.mjs', '_workspace.mjs', '_trace.mjs', '_looks.mjs', '_integrations.mjs', '_costs.mjs', '_home.mjs', '_notify.mjs', '_instruct.mjs', '_mail.mjs', '_product.mjs', '_audit.mjs', '_guard.mjs', '_prs.mjs', '_secrets.mjs', '_curator.mjs', '_wiki.mjs', '_llm.mjs', '_playbooks.mjs'].every((f) => fs.existsSync(path.join(STORE_ROOT, f)));
const RUNTIME_DIR = path.resolve(argValue('--runtime', STORE_RUNTIME_OK ? STORE_ROOT : path.join(__dirname, '..', 'harness', 'runtime')));
const BOARD_WRITES = args.includes('--allow-board-writes');
// Host header allowlist. Published from Docker the console listens on 0.0.0.0, and a hostile
// page could rebind its own DNS name to 127.0.0.1 to talk to it as if same-origin (which also
// defeats the custom-header CSRF guard on board writes). Only names you actually type are
// served; add more with ALBERT_CONSOLE_ALLOWED_HOSTS=name1,name2.
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'host.docker.internal',
  ...String(process.env.ALBERT_CONSOLE_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
function hostAllowed(req) {
  const raw = String(req.headers.host || '').toLowerCase();
  const name = raw.startsWith('[') ? raw.slice(0, raw.indexOf(']') + 1) : raw.split(':')[0];
  return ALLOWED_HOSTS.has(name);
}
// Docker Desktop does not deliver file events for every volume and host combination, so the
// container also polls. 0 disables polling (the default on a normal host).
const POLL_MS = Number(argValue('--poll', process.env.ALBERT_CONSOLE_POLL_MS || '0')) || 0;
// The runtime modules read their roots from the environment; point them at this console's.
process.env.ALBERT_STORE_ROOT = STORE_ROOT;
process.env.ALBERT_WORKSPACE_ROOT = WORKSPACE_ROOT;
// The visible name (ALBERT_BRAND_NAME, see harness/runtime/_brand.mjs). The repo's copy is
// read, not the store's: it is pure, and an older store install must not hide a rename.
let BRAND = { name: 'Amalia', acronym: 'A.M.A.L.I.A.', expansion: 'Autonomous Multi-Agent Loop for Implementation & Assurance', tag: 'amalia' };
try {
  BRAND = (await import('../harness/runtime/_brand.mjs')).brandFromEnv();
} catch (e) {
  console.error(`brand module unavailable (${e.message}); showing the default name`);
}
let W = null; // _workspace.mjs
let T = null; // _trace.mjs
let L = null; // _looks.mjs
let C = null; // _costs.mjs
let H = null; // _home.mjs
let O = null; // _office.mjs
let N = null; // _notify.mjs
let I = null; // _instruct.mjs
let A = null; // _audit.mjs
let K = null; // _wiki.mjs
let LL = null; // _llm.mjs
try {
  W = await import(pathToFileURL(path.join(RUNTIME_DIR, '_workspace.mjs')).href);
  T = await import(pathToFileURL(path.join(RUNTIME_DIR, '_trace.mjs')).href);
  L = await import(pathToFileURL(path.join(RUNTIME_DIR, '_looks.mjs')).href);
  C = await import(pathToFileURL(path.join(RUNTIME_DIR, '_costs.mjs')).href);
  H = await import(pathToFileURL(path.join(RUNTIME_DIR, '_home.mjs')).href);
  O = await import(pathToFileURL(path.join(RUNTIME_DIR, '_office.mjs')).href);
  N = await import(pathToFileURL(path.join(RUNTIME_DIR, '_notify.mjs')).href);
  I = await import(pathToFileURL(path.join(RUNTIME_DIR, '_instruct.mjs')).href);
  A = await import(pathToFileURL(path.join(RUNTIME_DIR, '_audit.mjs')).href);
  K = await import(pathToFileURL(path.join(RUNTIME_DIR, '_wiki.mjs')).href);
  LL = await import(pathToFileURL(path.join(RUNTIME_DIR, '_llm.mjs')).href);
} catch (e) {
  console.error(`runtime modules unavailable in ${RUNTIME_DIR} (${e.message}); board and trace endpoints are off`);
}

// ---------- helpers ----------
function stripBom(s) {
  // Files on this box may carry a UTF-8 BOM, which JSON.parse rejects.
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

async function readJson(file, fallback) {
  let raw;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return JSON.parse(stripBom(raw));
  } catch (e) {
    return { error: `failed to parse ${path.basename(file)}: ${e.message}` };
  }
}

async function readText(file, fallback = '') {
  try {
    return stripBom(await fsp.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function isUnsafeSegment(seg) {
  // Traversal guard: check both raw and decoded forms so %5C / %2E%2E cannot slip through.
  let decoded = seg;
  try {
    decoded = decodeURIComponent(seg);
  } catch {
    return true;
  }
  for (const s of [seg, decoded]) {
    if (s.includes('..') || s.includes('/') || s.includes('\\')) return true;
  }
  return false;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

// ---------- roster ----------
const CLASS_MAP = {
  'loop-planner': 'planner',
  'loop-product-owner': 'planner',
  'loop-project-manager': 'planner',
  'loop-worker': 'producer',
  'loop-data-scientist': 'producer',
  'loop-designer': 'producer',
  'loop-researcher': 'producer',
  'loop-devops': 'producer',
  'loop-documenter': 'producer',
  'loop-verifier-dev': 'critic',
  'loop-qa': 'critic',
  'loop-skeptic-research': 'critic',
  'loop-cleanup': 'maintainer',
  'loop-scribe': 'maintainer',
};

function parseFrontmatter(text) {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  const first = lines.findIndex((l) => l.trim() === '---');
  if (first === -1) return {};
  const second = lines.findIndex((l, i) => i > first && l.trim() === '---');
  if (second === -1) return {};
  const fm = {};
  let listKey = null;
  for (let i = first + 1; i < second; i++) {
    const line = lines[i];
    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch && listKey) {
      fm[listKey].push(listMatch[1].trim());
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === '') {
      // YAML list form: value lines follow as "- Tool".
      fm[key] = [];
      listKey = key;
    } else {
      fm[key] = value.trim();
      listKey = null;
    }
  }
  return fm;
}

async function buildRoster() {
  const agents = [
    { name: 'albert', class: 'orchestrator', role: BRAND.expansion || 'Orchestrator', model: 'session', tools: [] },
  ];
  let files = [];
  try {
    files = (await fsp.readdir(AGENTS_DIR)).filter((f) => f.startsWith('loop-') && f.endsWith('.md'));
  } catch {
    return { agents };
  }
  files.sort();
  for (const f of files) {
    const fm = parseFrontmatter(await readText(path.join(AGENTS_DIR, f)));
    const name = typeof fm.name === 'string' ? fm.name : f.replace(/\.md$/, '');
    const desc = typeof fm.description === 'string' ? fm.description : '';
    const dot = desc.indexOf('.');
    const role = dot === -1 ? desc : desc.slice(0, dot + 1);
    let tools = [];
    if (Array.isArray(fm.tools)) tools = fm.tools;
    else if (typeof fm.tools === 'string') tools = fm.tools.split(',').map((t) => t.trim()).filter(Boolean);
    agents.push({
      name,
      class: CLASS_MAP[name] || 'producer',
      role,
      model: typeof fm.model === 'string' && fm.model ? fm.model : 'sonnet',
      tools,
    });
  }
  return { agents };
}

// ---------- runs ----------
const PROGRESS_SUMMARY_KEYS = ['status', 'iteration', 'iterations_spent', 'tokens_spent', 'tasks_done', 'budget'];
// Only the documented progress.json schema fields; every other top-level
// string value is surfaced generically in progressNotes, never assumed.
const KNOWN_PROGRESS_KEYS = new Set([
  'run_id', 'status', 'iteration', 'iterations_spent', 'tokens_spent', 'tasks_done',
  'stuck_counter', 'iters_since_cleanup', 'budget',
]);

async function buildRuns() {
  const index = await readJson(path.join(STORE_ROOT, 'index.json'), { active_run_id: null, runs: [] });
  const indexRuns = Array.isArray(index.runs) ? index.runs : [];
  const runs = [];
  const owners = runOwners();
  for (const r of indexRuns) {
    // A malformed registry entry (non-string id) must not 500 the whole runs list.
    if (!r || typeof r.id !== 'string') continue;
    let progress = await readJson(path.join(STORE_ROOT, r.id, 'progress.json'), {});
    // Valid JSON that is not an object (e.g. a truncated write leaving `null`)
    // must not take down the endpoint.
    if (!progress || typeof progress !== 'object' || Array.isArray(progress)) progress = {};
    const summary = {};
    for (const k of PROGRESS_SUMMARY_KEYS) summary[k] = progress[k] ?? null;
    const card = await readJson(path.join(STORE_ROOT, r.id, 'card.json'), null);
    const owner = ownerForRun(r, owners, card);
    runs.push({
      id: r.id,
      project: r.project_path ? path.basename(r.project_path) : null,
      project_path: r.project_path ?? null,
      customer_id: owner ? owner.customer : null,
      project_id: owner ? owner.project : null,
      background: owner && W ? W.projectBackground(owner.customer, owner.project) : (L ? { ...L.DEFAULT_BACKGROUND, source: 'default' } : null),
      status: progress.status ?? null,
      indexStatus: r.status ?? null,
      progress: summary,
    });
  }
  return { active_run_id: index.active_run_id ?? null, runs };
}

function parseLedger(text) {
  const rows = [];
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '');
  for (let i = 1; i < lines.length; i++) {
    // Notes may contain commas, so only the first 5 commas delimit fields.
    const fields = [];
    let rest = lines[i];
    for (let j = 0; j < 5; j++) {
      const idx = rest.indexOf(',');
      if (idx === -1) {
        fields.push(rest);
        rest = '';
      } else {
        fields.push(rest.slice(0, idx));
        rest = rest.slice(idx + 1);
      }
    }
    rows.push({
      iteration: fields[0] ?? '',
      task_id: fields[1] ?? '',
      role: fields[2] ?? '',
      verdict: fields[3] ?? '',
      evidence: fields[4] ?? '',
      notes: rest,
    });
  }
  return rows;
}

async function buildRunDetail(id) {
  const dir = path.join(STORE_ROOT, id);
  try {
    const st = await fsp.stat(dir);
    if (!st.isDirectory()) return null;
  } catch {
    return null;
  }

  const goal = await readText(path.join(dir, 'goal.md'), '');
  const project = await readJson(path.join(dir, 'project.json'), {});
  const tasks = await readJson(path.join(dir, 'tasks.json'), {});
  const progress = await readJson(path.join(dir, 'progress.json'), {});

  const progressNotes = [];
  if (progress && typeof progress === 'object' && !Array.isArray(progress)) {
    for (const [key, value] of Object.entries(progress)) {
      if (!KNOWN_PROGRESS_KEYS.has(key) && typeof value === 'string') {
        progressNotes.push({ key, text: value });
      }
    }
  }

  const ledger = parseLedger(await readText(path.join(dir, 'ledger.csv'), ''));

  const iterations = [];
  try {
    const entries = await fsp.readdir(path.join(dir, 'iterations'), { withFileTypes: true });
    const numbered = entries.filter((e) => e.isDirectory() && /^\d+$/.test(e.name));
    numbered.sort((a, b) => Number(a.name) - Number(b.name));
    for (const e of numbered) {
      let logs = [];
      try {
        const files = await fsp.readdir(path.join(dir, 'iterations', e.name), { withFileTypes: true });
        logs = files.filter((f) => f.isFile()).map((f) => f.name);
      } catch { /* unreadable iteration dir: list it with no logs */ }
      iterations.push({ n: Number(e.name), logs });
    }
  } catch { /* no iterations dir yet */ }

  let events = [];
  const eventsText = await readText(path.join(dir, 'events.jsonl'), '');
  if (eventsText) {
    const parsed = [];
    for (const line of eventsText.split('\n')) {
      const trimmed = line.replace(/\r$/, '').trim();
      if (!trimmed) continue;
      try {
        parsed.push(JSON.parse(stripBom(trimmed)));
      } catch { /* skip malformed event lines */ }
    }
    events = parsed.slice(-500);
  }

  return { id, goal, project, tasks, progress, progressNotes, ledger, iterations, events };
}

// ---------- workspace (Kanban) ----------
function boardSummary(board) {
  const counts = {};
  for (const c of board.cards || []) counts[c.column] = (counts[c.column] || 0) + 1;
  return counts;
}

// Schedules and triggers without secret hashes: the console never needs them.
function publicSchedules(sched) {
  return {
    min_interval_minutes: sched.min_interval_minutes,
    max_enabled: sched.max_enabled,
    auto_pause_after_failures: sched.auto_pause_after_failures,
    schedules: (sched.schedules || []).map((x) => ({
      id: x.id, cron: x.cron, enabled: x.enabled, next_run_at: x.next_run_at || null,
      last_fired_at: x.last_fired_at || null, consecutive_failures: x.consecutive_failures || 0,
      paused_reason: x.paused_reason || null, title: x.card_template?.title || '',
    })),
    triggers: (sched.triggers || []).map((x) => ({
      id: x.id, kind: x.kind, enabled: x.enabled, repository: x.repository || null,
      events: x.events || [], title: x.card_template?.title || '', last_seen: x.last_seen || null,
    })),
  };
}

function buildWorkspace() {
  if (!W) return { available: false, customers: [], projects: [] };
  const ws = W.loadWorkspace();
  return {
    available: true,
    board_writes: BOARD_WRITES,
    columns: W.COLUMNS,
    human_columns: [...W.HUMAN_COLUMNS],
    customers: (ws.customers || []).map((c) => {
      const full = W.getCustomer(c.id) || c;
      return {
        id: c.id, name: full.name || c.id, timezone: full.timezone || null,
        allowed_hours: full.allowed_hours || null, week_token_budget: full.week_token_budget || null,
        background: full.background || null,
      };
    }),
    projects: (ws.projects || []).map((p) => ({
      id: p.id, customer: p.customer, name: p.name || p.id, path: p.path, base_branch: p.base_branch || null,
      counts: boardSummary(W.readBoard(p.customer, p.id)),
      background: p.background || null,
      effective_background: W.projectBackground(p.customer, p.id),
    })),
  };
}

// Everything the CONFIG menu edits, in one read: each customer with its hours, budgets and
// background, and each project with its folder, roles, limits and integrations. Tokens are
// never here: they live in the runner's environment.
function buildSetup() {
  if (!W) return { available: false, customers: [], projects: [] };
  const ws = W.loadWorkspace();
  return {
    available: true,
    board_writes: BOARD_WRITES,
    roles: W.ROLES,
    tiers: W.TIERS,
    telemetry: W.TELEMETRY,
    background_presets: L ? L.BACKGROUND_PRESETS : [],
    projects_root: listProjectFolders(),
    customers: (ws.customers || []).map((c) => {
      const full = W.getCustomer(c.id) || c;
      return {
        id: c.id, name: full.name || c.id, timezone: full.timezone || null,
        allowed_hours: full.allowed_hours || null, conventions: full.conventions || '',
        week_token_budget: full.week_token_budget ?? null, week_cost_budget: full.week_cost_budget ?? null,
        paused: !!full.paused, paused_reason: full.paused_reason || null,
        background: full.background || null, created: full.created || null,
        goals: W.readGoals ? W.readGoals(c.id) : null,
      };
    }),
    projects: (ws.projects || []).map((p) => {
      const roles = W.readRoles(p.customer, p.id);
      return {
        id: p.id, customer: p.customer, name: p.name || p.id, path: p.path, base_branch: p.base_branch || null,
        platform: p.platform || null, background: p.background || null,
        counts: boardSummary(W.readBoard(p.customer, p.id)),
        roles: {
          allowed_roles: roles.allowed_roles, model_cap: roles.model_cap, telemetry: roles.telemetry,
          relax_for_schedule: !!roles.relax_for_schedule, wip: roles.wip, budget: roles.budget,
          paused: !!roles.paused, paused_reason: roles.paused_reason || null,
        },
        integrations: W.readIntegrations(p.customer, p.id),
        // links and titles only: the local copies stay on disk for the documenter
        wiki_pages: K ? K.listPages(p.customer, p.id).map(({ copy, ...pg }) => pg) : [],
        goals: W.readGoals ? W.readGoals(p.customer, p.id) : null,
        effective_goals: W.effectiveGoals ? W.effectiveGoals(p.customer, p.id) : null,
      };
    }),
  };
}

// Goals, rules and delivery for a customer (proj null) or a project. The body replaces the
// stored document; _workspace.mjs validates it.
async function handleGoalsWrite(req, res, cust, proj) {
  if (writeGuard(req, res)) return;
  if (!W || !W.setGoals) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req, 32 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  try {
    const goals = W.setGoals(cust, proj, { goals: body.goals, rules: body.rules, delivery: body.delivery });
    broadcast('workspace', { customer: cust, project: proj || undefined });
    return sendJson(res, 200, { goals, effective: proj ? W.effectiveGoals(cust, proj) : null });
  } catch (e) {
    return sendJson(res, /no such/.test(e.message) ? 404 : 400, { error: e.message });
  }
}

// --- project memory --------------------------------------------------------------------------

function memoryView(cust, proj) {
  const m = W.readMemory(cust, proj);
  return { settings: m.settings, entries: m.entries };
}

/** Every customer's and project's memory, what each project's runs get, and what waits for you. */
function buildMemory() {
  if (!W || !W.readMemory) return { available: false, kinds: [], customers: [], projects: [], proposals: [] };
  const ws = W.loadWorkspace();
  const proposals = [];
  const customers = ws.customers.map((c) => {
    let memory = { settings: null, entries: [] };
    try { memory = memoryView(c.id, null); } catch { /* unreadable file: shown empty */ }
    for (const e of memory.entries) if (e.status === 'proposed') proposals.push({ customer: c.id, project: null, entry: e });
    return { id: c.id, name: (W.getCustomer(c.id) || {}).name || c.id, memory };
  });
  const projects = ws.projects.map((p) => {
    let memory = { settings: null, entries: [] };
    let preview = null;
    let stale = [];
    try {
      memory = memoryView(p.customer, p.id);
      const b = W.memoryBlock(p.customer, p.id);
      preview = { text: b.text, hash: b.hash, tokens: b.tokens, budget: b.budget, entries: b.entries, left_out: b.left_out };
      stale = W.staleMemory(p.customer, p.id).map((e) => e.id);
    } catch { /* unreadable file: shown empty */ }
    for (const e of memory.entries) if (e.status === 'proposed') proposals.push({ customer: p.customer, project: p.id, entry: e });
    return { customer: p.customer, id: p.id, name: p.name || p.id, memory, preview, stale };
  });
  proposals.sort((a, b) => String(b.entry.created).localeCompare(String(a.entry.created)));
  return { available: true, writable: BOARD_WRITES, kinds: W.MEMORY_KINDS, customers, projects, proposals };
}

async function handleMemoryWrite(req, res, cust, proj) {
  if (writeGuard(req, res)) return;
  if (!W || !W.addMemory) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req, 16 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  try {
    const id = typeof body.id === 'string' ? body.id : null;
    let result;
    switch (body.action) {
      case 'add': result = W.addMemory(cust, proj, { kind: body.kind, text: body.text, evidence: body.evidence, pinned: body.pinned }, { by: 'console' }); break;
      case 'update': result = W.updateMemory(cust, proj, id, Object.fromEntries(['kind', 'text', 'evidence', 'pinned', 'status'].filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))); break;
      case 'keep': result = W.decideMemory(cust, proj, id, 'keep', { text: body.text, kind: body.kind }); break;
      case 'drop': result = W.decideMemory(cust, proj, id, 'drop'); break;
      case 'retire': result = W.updateMemory(cust, proj, id, { status: 'retired' }); break;
      case 'restore': result = W.updateMemory(cust, proj, id, { status: 'active' }); break;
      case 'forget': result = W.forgetMemory(cust, proj, id); break;
      case 'settings': result = W.setMemorySettings(cust, proj, { budget_tokens: body.budget_tokens, auto_accept: body.auto_accept }); break;
      default: return sendJson(res, 400, { error: 'action must be add, update, keep, drop, retire, restore, forget or settings' });
    }
    broadcast('memory', { customer: cust, project: proj || undefined });
    return sendJson(res, 200, { result, memory: memoryView(cust, proj) });
  } catch (e) {
    return sendJson(res, /no such|no memory entry/.test(e.message) ? 404 : 400, { error: e.message });
  }
}

// ---------- local models and playbooks ----------
function buildModels() {
  if (!W || !W.readModelSettings || !LL) return { available: false };
  const settings = W.readModelSettings();
  let usage = null;
  try {
    usage = LL.jobUsage({ days: 30, haikuRate: C && C.blendedRate ? C.blendedRate(C.readPricing(), 'haiku') : null });
  } catch (e) {
    usage = null;
  }
  return {
    available: true,
    writable: BOARD_WRITES,
    settings,
    jobs: W.MODEL_JOBS.map((j) => ({ id: j, info: W.MODEL_JOB_INFO[j], route: LL.routeFor(j, settings).provider })),
    status: LL.ollamaStatus(),
    usage,
  };
}

async function handleModelsWrite(req, res, test) {
  if (writeGuard(req, res)) return;
  if (!W || !W.setModelSettings || !LL) return sendJson(res, 503, { error: 'model settings unavailable' });
  let body;
  try {
    body = await readBody(req, 16 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  try {
    if (test) {
      // Reach Ollama from here to list its models; the result is not recorded (the store is the runner's).
      const url = String(body.url || W.readModelSettings().ollama.url).trim().replace(/\/+$/, '');
      return sendJson(res, 200, { url, ...(await LL.listOllamaModels(url, { record: false })) });
    }
    const settings = W.setModelSettings({ ollama: body.ollama, jobs: body.jobs, fallback: body.fallback });
    broadcast('workspace', { models: true });
    return sendJson(res, 200, { settings });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

function playbookView(cust, proj) {
  const pbs = W.readPlaybooks(cust, proj).playbooks;
  const wiki = K ? W.readWiki(cust, proj) : { playbooks: {} };
  const integ = W.readIntegrations(cust, proj);
  return {
    playbooks: pbs.map((pb) => ({ ...pb, page: wiki.playbooks[pb.id] ? { url: wiki.playbooks[pb.id].url, published_at: wiki.playbooks[pb.id].published_at } : null })),
    wiki: { enabled: !!integ.wiki.enabled && !!integ.wiki.doc_id, sync: wiki.playbook_sync || null, index_url: wiki.sections && wiki.sections.playbook && integ.wiki.workspace_id ? `https://app.clickup.com/${integ.wiki.workspace_id}/v/dc/${integ.wiki.doc_id}/${wiki.sections.playbook}` : null },
  };
}

function buildPlaybooks() {
  if (!W || !W.readPlaybooks) return { available: false };
  const ws = W.loadWorkspace();
  const projects = ws.projects.map((p) => ({ customer: p.customer, id: p.id, name: p.name || p.id, roles: W.readRoles(p.customer, p.id).allowed_roles, ...playbookView(p.customer, p.id) }));
  const proposals = [];
  for (const p of projects) for (const pb of p.playbooks) if (pb.status === 'proposed') proposals.push({ customer: p.customer, project: p.id, playbook: pb });
  return {
    available: true,
    writable: BOARD_WRITES,
    roles: W.ROLES,
    tiers: ['haiku', 'sonnet', 'opus'],
    starters: Object.entries(W.STARTER_PLAYBOOKS).map(([key, s]) => ({ key, name: s.name, description: s.description, schedule: s.schedule })),
    projects,
    proposals,
  };
}

async function handlePlaybookWrite(req, res, cust, proj) {
  if (writeGuard(req, res)) return;
  if (!W || !W.addPlaybook) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req, 32 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  const id = typeof body.id === 'string' ? body.id : '';
  const fields = {};
  for (const k of ['name', 'description', 'role', 'model', 'title', 'goal', 'success_criteria', 'labels', 'priority', 'variables', 'schedule']) if (body.playbook && body.playbook[k] !== undefined) fields[k] = body.playbook[k];
  try {
    let result;
    switch (body.action) {
      case 'add': result = W.addPlaybook(cust, proj, fields, { status: 'active', source: 'you', by: 'console' }); break;
      case 'update': result = W.updatePlaybook(cust, proj, id, fields, { by: 'console' }); break;
      case 'keep': {
        if (Object.keys(fields).length) W.updatePlaybook(cust, proj, id, fields, { by: 'console' });
        result = W.setPlaybookStatus(cust, proj, id, 'keep', { by: 'console' });
        break;
      }
      case 'dismiss': case 'archive': case 'restore':
        result = W.setPlaybookStatus(cust, proj, id, body.action, { by: 'console', reason: body.reason ? String(body.reason).slice(0, 300) : null });
        break;
      case 'starter': result = W.adoptStarter(cust, proj, String(body.starter || ''), { by: 'console' }); break;
      case 'run': {
        // People add cards to backlog or ready only, as on the board.
        const column = body.column === 'ready' ? 'ready' : 'backlog';
        const vars = body.vars && typeof body.vars === 'object' ? body.vars : {};
        result = W.runPlaybook(cust, proj, id, { vars, column, by: 'console' });
        broadcast('board', { customer: cust, project: proj });
        break;
      }
      case 'publish': {
        if (!K) return sendJson(res, 503, { error: 'wiki module unavailable' });
        result = K.retryPlaybooks(cust, proj);
        break;
      }
      default: return sendJson(res, 400, { error: 'action must be add, update, keep, dismiss, archive, restore, starter, run or publish' });
    }
    broadcast('workspace', { customer: cust, project: proj, playbooks: true });
    return sendJson(res, 200, { result, ...playbookView(cust, proj) });
  } catch (e) {
    return sendJson(res, /no such/.test(e.message) ? 404 : 400, { error: e.message });
  }
}

const PROJECT_LIMITS = ['max_iterations_per_run', 'max_tokens_per_run', 'wall_hours_per_run'];

async function handleSettingsWrite(req, res, cust, proj) {
  if (writeGuard(req, res)) return;
  if (!W) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req, 16 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  try {
    if (!proj) {
      const patch = {};
      for (const k of ['name', 'timezone', 'allowed_hours', 'days', 'conventions']) if (body[k] !== undefined) patch[k] = body[k] === null ? '' : String(body[k]).slice(0, 2000);
      const customer = W.updateCustomer(cust, patch);
      broadcast('workspace', { customer: cust });
      return sendJson(res, 200, { customer });
    }
    if (!W.getProject(cust, proj)) return sendJson(res, 404, { error: `no such project: ${cust}/${proj}` });
    const patch = {};
    for (const k of ['name', 'base_branch', 'platform']) if (body[k] !== undefined) patch[k] = body[k] === null ? '' : String(body[k]).slice(0, 300);
    if (body.path !== undefined && String(body.path).trim()) {
      // a new folder must sit under the projects folder, as when the project was created
      const root = projectsRootDir();
      if (!root) return sendJson(res, 400, { error: `the projects folder (${W.projectsRoot()}) is not available here; change the path with the command line` });
      const rel = String(body.path).trim().replace(/\\/g, '/');
      const folder = path.resolve(root, rel);
      const inside = path.relative(root, folder);
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return sendJson(res, 400, { error: `pick a folder under ${root}` });
      let isDirectory = false;
      try { isDirectory = fs.statSync(folder).isDirectory(); } catch { /* missing */ }
      if (!isDirectory) return sendJson(res, 400, { error: `${rel} is not a folder under ${root}` });
      patch.path = inside.split(path.sep).join('/');
    }
    // Validate role and limit changes before writing anything, so a bad form changes nothing.
    const roles = {};
    if (Array.isArray(body.allowed_roles)) {
      roles.allowed_roles = body.allowed_roles.map(String);
      if (!roles.allowed_roles.length) return sendJson(res, 400, { error: 'pick at least one role' });
      for (const r of roles.allowed_roles) if (!W.ROLES.includes(r)) return sendJson(res, 400, { error: `unknown role ${r}` });
    }
    if (body.model_cap !== undefined) {
      if (!W.TIERS.includes(String(body.model_cap))) return sendJson(res, 400, { error: `model_cap must be one of ${W.TIERS.join(', ')}` });
      roles.model_cap = String(body.model_cap);
    }
    if (body.telemetry !== undefined) {
      if (!W.TELEMETRY.includes(String(body.telemetry))) return sendJson(res, 400, { error: `telemetry must be one of ${W.TELEMETRY.join(', ')}` });
      roles.telemetry = String(body.telemetry);
    }
    if (body.relax_for_schedule !== undefined) roles.relax_for_schedule = body.relax_for_schedule === true || body.relax_for_schedule === 'true';
    if (body.wip_in_progress !== undefined) {
      const n = Number(body.wip_in_progress);
      if (!Number.isInteger(n) || n < 1 || n > 10) return sendJson(res, 400, { error: 'cards in progress at once must be 1 to 10' });
      roles.wip = { in_progress: n };
    }
    const budget = {};
    for (const k of PROJECT_LIMITS) {
      if (body[k] === undefined) continue;
      const n = Number(body[k]);
      if (!Number.isFinite(n) || n <= 0) return sendJson(res, 400, { error: `${k} must be a positive number` });
      budget[k] = n;
    }
    if (Object.keys(budget).length) roles.budget = budget;
    const project = Object.keys(patch).length ? W.updateProject(cust, proj, patch) : W.getProject(cust, proj);
    if (Object.keys(roles).length) W.setRoles(cust, proj, roles);
    broadcast('workspace', { customer: cust, project: proj });
    broadcast('board', { customer: cust, project: proj });
    return sendJson(res, 200, { project, roles: W.readRoles(cust, proj) });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

// Which customer/project a run belongs to: the dispatcher writes card.json into runs it
// launches; runs started by hand are matched by a board card that lists them, then by path.
function runOwners() {
  const out = new Map();
  if (!W) return out;
  const ws = W.loadWorkspace();
  for (const p of ws.projects || []) {
    for (const c of W.readBoard(p.customer, p.id).cards || []) {
      for (const id of [c.active_run_id, ...(Array.isArray(c.run_ids) ? c.run_ids : [])]) {
        if (typeof id === 'string' && id) out.set(id, { customer: p.customer, project: p.id });
      }
    }
  }
  return out;
}

function ownerForRun(r, owners, card) {
  if (card && typeof card.customer === 'string' && typeof card.project === 'string') return { customer: card.customer, project: card.project };
  if (owners.has(r.id)) return owners.get(r.id);
  if (W && r.project_path) {
    const base = path.basename(String(r.project_path));
    const p = (W.loadWorkspace().projects || []).find((x) => x.path && path.basename(String(x.path)) === base);
    if (p) return { customer: p.customer, project: p.id };
  }
  return null;
}

// Agent audit (harness/runtime/_audit.mjs): definitions sit in --agents; skills and the
// executor workflow are its siblings once installed, else the repo's harness folder.
const HARNESS_DIR = path.join(__dirname, '..', 'harness');
function siblingOr(name) {
  const p = path.join(path.dirname(AGENTS_DIR), name);
  return fs.existsSync(p) ? p : path.join(HARNESS_DIR, name);
}
const AUDIT_DIRS = {
  agentsDir: fs.existsSync(AGENTS_DIR) ? AGENTS_DIR : path.join(HARNESS_DIR, 'agents'),
  skillsDir: siblingOr('skills'),
  workflowsDir: siblingOr('workflows'),
};

/** Every agent worth auditing: the orchestrator, each definition file, every look. */
function auditAgentNames() {
  const names = new Set(['albert']);
  try {
    for (const f of fs.readdirSync(AUDIT_DIRS.agentsDir)) if (f.endsWith('.md')) names.add(f.slice(0, -3));
  } catch { /* no agents dir */ }
  if (L) for (const n of Object.keys(L.DEFAULT_LOOKS)) names.add(n);
  return [...names].filter((n) => /^[A-Za-z0-9._-]{1,80}$/.test(n)).sort((a, b) => (a === 'albert' ? -1 : b === 'albert' ? 1 : a.localeCompare(b)));
}

function buildAudit(name, q) {
  const owners = W ? runOwners() : new Map();
  const audit = A.auditAgent(name, {
    ...AUDIT_DIRS,
    run: q.get('run') || undefined,
    days: q.get('days') || undefined,
    customer: q.get('customer') || undefined,
    project: q.get('project') || undefined,
    owner: (runId, dir) => {
      if (owners.has(runId)) return owners.get(runId);
      const pj = (() => { try { return JSON.parse(stripBom(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'))); } catch { return {}; } })();
      return ownerForRun({ id: runId, project_path: pj.project_path }, owners, null);
    },
  });
  // Claude Code sessions that dispatched this agent type: counts and times only, from the
  // transcript adapter's allowlist (never a prompt or a reply).
  audit.sessions = [];
  for (const sess of listSessions()) {
    const hit = (sess.agents || []).find((x) => x && x.agentType === name);
    if (hit) audit.sessions.push({ session_id: sess.session_id, project: sess.project || null, title: sess.title || null, count: hit.count, last_seen: hit.lastSeen, model: hit.model });
  }
  return audit;
}

function buildLooks() {
  const names = Object.keys(L.DEFAULT_LOOKS);
  return {
    catalog: L.CATALOG,
    looks: L.effectiveLooks(W.readLooks(), names),
    writable: BOARD_WRITES,
  };
}

function writeGuard(req, res) {
  if (!BOARD_WRITES) return sendJson(res, 403, { error: 'writes are off; start the console with --allow-board-writes' }) || true;
  if (req.headers['x-albert-board'] !== '1') return sendJson(res, 403, { error: 'missing X-Albert-Board header' }) || true;
  return false;
}

async function handleLookWrite(req, res, agent) {
  if (writeGuard(req, res)) return;
  let body;
  try {
    body = await readBody(req, 4096);
    const saved = W.setLook(agent, body && body.reset === true ? null : body);
    broadcast('looks', { agent });
    return sendJson(res, 200, { agent, saved, look: L.effectiveLooks(W.readLooks(), [agent])[agent] });
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
}

async function handleBackgroundWrite(req, res, cust, proj) {
  if (writeGuard(req, res)) return;
  try {
    const body = await readBody(req, 4096);
    const bg = body && body.clear === true ? null : body;
    const saved = proj ? W.setProjectBackground(cust, proj, bg) : W.setCustomerBackground(cust, bg);
    broadcast('workspace', { customer: cust, project: proj || null });
    return sendJson(res, 200, { background: saved });
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
}

const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function serveBackground(res, raw) {
  if (isUnsafeSegment(raw)) return sendJson(res, 400, { error: 'invalid path' });
  const file = W.backgroundImagePath(decodeURIComponent(raw));
  if (!file) return sendJson(res, 400, { error: 'invalid image name' });
  try {
    const data = await fsp.readFile(file);
    // Images come from the workspace, which people fill by hand: never let one be sniffed as
    // something else, and keep it out of the page's script origin.
    res.writeHead(200, {
      'Content-Type': IMAGE_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-cache',
    });
    return res.end(data);
  } catch {
    return sendJson(res, 404, { error: 'image not found' });
  }
}

function buildBoard(cust, proj) {
  if (!W || !W.getProject(cust, proj)) return null;
  return {
    background: W.projectBackground(cust, proj),
    customer: W.getCustomer(cust),
    project: W.getProject(cust, proj),
    roles: W.readRoles(cust, proj),
    board: withWaiting(W.readBoard(cust, proj)),
    schedules: publicSchedules(W.readSchedules(cust, proj)),
    // settings and last sync only: tokens live in the runner's environment, never here
    integrations: W.readIntegrations ? W.readIntegrations(cust, proj) : null,
  };
}

// What each card still waits on, so the board can say "after C-3" without redoing the rule.
function withWaiting(board) {
  return { ...board, cards: board.cards.map((c) => ({ ...c, waiting_on: W.waitingOn ? W.waitingOn(board, c) : [] })) };
}

// ---------- setup: customers and projects from the console ----------
// Projects created here must be existing folders under the projects root (ALBERT_PROJECTS_DIR,
// /projects in Docker): a browser form must not be able to point the runner at any folder on
// the machine. The CLI stays the way to register a project anywhere else.
function projectsRootDir() {
  if (!W) return null;
  try {
    const r = path.resolve(W.projectsRoot());
    return fs.statSync(r).isDirectory() ? r : null;
  } catch {
    return null;
  }
}

function listProjectFolders() {
  const root = projectsRootDir();
  if (!root) return { root: W ? W.projectsRoot() : null, available: false, folders: [] };
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 500);
  } catch { /* unreadable root: offer nothing */ }
  return { root, available: true, folders: names };
}

const SETUP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

async function handleSetupWrite(req, res, kind, cust) {
  if (writeGuard(req, res)) return;
  if (!W) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req, 16 * 1024);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  const str = (v, max) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
  try {
    if (kind === 'customer') {
      const id = str(body.id, 40);
      if (!SETUP_ID.test(id)) return sendJson(res, 400, { error: 'id must be a short lowercase word (letters, digits, dashes)' });
      if (W.getCustomer(id)) return sendJson(res, 409, { error: `customer ${id} already exists` });
      const timezone = str(body.timezone, 64) || undefined;
      if (timezone) {
        try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { return sendJson(res, 400, { error: `unknown time zone ${timezone}` }); }
      }
      const customer = W.addCustomer(id, {
        name: str(body.name, 80) || id,
        timezone,
        allowedHours: str(body.allowed_hours, 11) || undefined,
        days: str(body.days, 20) || undefined,
        weekTokens: Number(body.week_tokens) > 0 ? Number(body.week_tokens) : undefined,
        conventions: str(body.conventions, 2000) || undefined,
      });
      broadcast('workspace', { customer: id });
      return sendJson(res, 201, { customer });
    }
    // project
    if (!W.getCustomer(cust)) return sendJson(res, 404, { error: `no such customer: ${cust}` });
    const id = str(body.id, 40);
    if (!SETUP_ID.test(id)) return sendJson(res, 400, { error: 'id must be a short lowercase word (letters, digits, dashes)' });
    if (W.getProject(cust, id)) return sendJson(res, 409, { error: `project ${cust}/${id} already exists` });
    const root = projectsRootDir();
    if (!root) return sendJson(res, 400, { error: `the projects folder (${W.projectsRoot()}) is not available here; register the project with: node _workspace.mjs project add ${cust} ${id} --path <folder>` });
    const rel = str(body.path, 300).replace(/\\/g, '/');
    const folder = path.resolve(root, rel);
    const inside = path.relative(root, folder);
    if (!rel || !inside || inside.startsWith('..') || path.isAbsolute(inside)) return sendJson(res, 400, { error: `pick a folder under ${root}` });
    let isDirectory = false;
    try { isDirectory = fs.statSync(folder).isDirectory(); } catch { /* missing */ }
    if (!isDirectory) return sendJson(res, 400, { error: `${rel} is not a folder under ${root}` });
    const baseBranch = str(body.base_branch, 100);
    if (baseBranch && (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.startsWith('-'))) return sendJson(res, 400, { error: 'base_branch must be a plain branch name' });
    const rolesPatch = {};
    if (Array.isArray(body.allowed_roles) && body.allowed_roles.length) rolesPatch.allowed_roles = body.allowed_roles.map(String);
    if (body.model_cap) rolesPatch.model_cap = String(body.model_cap);
    // Validate the roles before creating anything, so a bad form leaves no half project.
    for (const r of rolesPatch.allowed_roles || []) if (!W.ROLES.includes(r)) return sendJson(res, 400, { error: `unknown role ${r}` });
    if (rolesPatch.model_cap && !W.TIERS.includes(rolesPatch.model_cap)) return sendJson(res, 400, { error: `model_cap must be one of ${W.TIERS.join(', ')}` });
    const project = W.addProject(cust, id, { path: inside.split(path.sep).join('/'), name: str(body.name, 80) || id, baseBranch: baseBranch || undefined });
    if (Object.keys(rolesPatch).length) W.setRoles(cust, id, rolesPatch);
    broadcast('workspace', { customer: cust, project: id });
    return sendJson(res, 201, { project, roles: W.readRoles(cust, id) });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

async function buildDispatcher() {
  const state = await readJson(path.join(STORE_ROOT, '_dispatcher.json'), null);
  const limit = await readJson(path.join(STORE_ROOT, '_rate_limit.json'), null);
  const updated = state && Date.parse(state.updated_at || '');
  return {
    present: !!state,
    // The dispatcher writes its state every tick (60 s by default); three missed ticks is down.
    alive: !!(updated && Date.now() - updated < 3 * 60 * 1000 + 30000),
    updated_at: state?.updated_at || null,
    children: state?.children || [],
    paused: state?.paused && typeof state.paused.reason === 'string' ? { reason: state.paused.reason.slice(0, 200) } : null,
    rate_limit: limit && !limit.error ? limit : null,
    // What the runner says about email: whether SMTP and IMAP are configured and the last
    // error. Only these fields pass; the runner never writes credentials here anyway.
    mail: state?.mail && typeof state.mail === 'object' ? {
      smtp: !!state.mail.smtp, imap: !!state.mail.imap,
      provider: ['gmail', 'smtp'].includes(state.mail.provider) ? state.mail.provider : null,
      from: typeof state.mail.from === 'string' ? state.mail.from.slice(0, 200) : null,
      inbox: typeof state.mail.inbox === 'string' ? state.mail.inbox.slice(0, 200) : null,
      last_error: typeof state.mail.last_error === 'string' ? state.mail.last_error.slice(0, 300) : null,
      last_poll_at: state.mail.last_poll_at || null, last_sent_at: state.mail.last_sent_at || null,
      poll_seconds: Number(state.mail.poll_seconds) || null,
    } : null,
  };
}

async function readBody(req, max = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

async function handleBoardWrite(req, res, cust, proj, rest) {
  if (!BOARD_WRITES) return sendJson(res, 403, { error: 'board writes are off; start the console with --allow-board-writes' });
  if (req.headers['x-albert-board'] !== '1') return sendJson(res, 403, { error: 'missing X-Albert-Board header' });
  if (!W || !W.getProject(cust, proj)) return sendJson(res, 404, { error: 'no such project' });
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  try {
    if (rest === 'cards') {
      // People add cards to backlog or ready only; the initiator is always human here.
      const fields = {};
      for (const k of ['title', 'goal', 'success_criteria', 'role', 'model', 'priority', 'labels', 'merge_policy', 'stop_after', 'telemetry', 'column']) {
        if (body[k] !== undefined) fields[k] = body[k];
      }
      if (fields.column && !['backlog', 'ready'].includes(fields.column)) fields.column = 'backlog';
      const card = W.addCard(cust, proj, { ...fields, initiator: 'human' }, { by: 'console' });
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 201, { card });
    }
    const edit = rest.match(/^cards\/([A-Za-z0-9._@:-]+)$/);
    if (edit) {
      // Planning only: role, model, priority, depends_on and the text fields. The runtime
      // refuses cards a run already owns and roles the project does not allow.
      const patch = {};
      for (const k of W.PLANNING_FIELDS || []) if (body[k] !== undefined) patch[k] = body[k];
      const card = W.updateCard(cust, proj, edit[1], patch, { by: 'console', note: body.note ? String(body.note).slice(0, 2000) : undefined });
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 200, { card });
    }
    // Integrations: the console edits settings and asks for a sync; the runner, which holds
    // the tokens, does the talking to GitHub and ClickUp on its next tick.
    if (rest === 'integrations/sync') {
      const integrations = W.requestSync(cust, proj);
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 200, { integrations });
    }
    // The documenter's failed publish: forget the failure so the runner tries on its next tick.
    if (rest === 'wiki/retry') {
      if (!K) return sendJson(res, 503, { error: 'wiki module unavailable' });
      const r = K.retryPublish(cust, proj, String(body.card || ''));
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 200, r);
    }
    const integ = rest.match(/^integrations\/(github|clickup|wiki)$/);
    if (integ) {
      const allowed = integ[1] === 'github'
        ? ['enabled', 'repository', 'labels', 'import', 'write_back', 'close_on_done']
        : integ[1] === 'wiki'
          ? ['enabled', 'provider', 'workspace_id', 'doc_id', 'parent_page_id', 'assets_task_id']
          : ['enabled', 'list_id', 'tags', 'import', 'write_back', 'done_status'];
      const patch = {};
      for (const k of allowed) if (body[k] !== undefined) patch[k] = body[k];
      const integrations = W.setIntegration(cust, proj, integ[1], patch);
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 200, { integrations });
    }
    const dismiss = rest.match(/^cards\/([A-Za-z0-9._@:-]+)\/dismiss$/);
    if (dismiss) {
      const card = W.dismissQuestions(cust, proj, dismiss[1], { by: 'console', note: body.note ? String(body.note).slice(0, 300) : undefined });
      broadcast('board', { customer: cust, project: proj });
      broadcast('home', { kind: 'dismiss' });
      return sendJson(res, 200, { card });
    }
    const move = rest.match(/^cards\/([A-Za-z0-9._@:-]+)\/move$/);
    if (move) {
      const card = W.moveCard(cust, proj, move[1], String(body.to || ''), { by: 'console', note: body.note ? String(body.note).slice(0, 2000) : undefined });
      broadcast('board', { customer: cust, project: proj });
      return sendJson(res, 200, { card });
    }
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
  return sendJson(res, 404, { error: 'not found' });
}

// Pause switches and weekly budgets for a customer, or one of its projects. Same guards as
// board writes: the console must be started with --allow-board-writes, and the request must
// carry the custom header a cross-site form cannot send.
async function handleSpendWrite(req, res) {
  if (!BOARD_WRITES) return sendJson(res, 403, { error: 'board writes are off; start the console with --allow-board-writes' });
  if (req.headers['x-albert-board'] !== '1') return sendJson(res, 403, { error: 'missing X-Albert-Board header' });
  if (!W) return sendJson(res, 503, { error: 'workspace module unavailable' });
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  const cust = String(body.customer || '');
  const proj = body.project ? String(body.project) : null;
  if (!cust || isUnsafeSegment(cust) || (proj && isUnsafeSegment(proj))) return sendJson(res, 400, { error: 'customer (and optional project) must be plain ids' });
  const patch = {};
  for (const k of ['paused', 'paused_reason', 'week_token_budget', 'week_cost_budget']) if (body[k] !== undefined) patch[k] = body[k];
  try {
    const out = W.setSpendControls(cust, proj, patch);
    broadcast('board', { customer: cust, project: proj });
    return sendJson(res, 200, { ok: true, controls: out });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

// ---------- home: instructions and notification settings ----------
// Same guards as board writes. Instructions typed here are applied at once (you are at the
// keyboard); answers and steers are noted on the card and the runner hands them to the run.
// Email instructions wait as pending until accepted here. The console never sends mail: the
// TEST button only queues a message the runner sends on its next tick.
async function handleHomeWrite(req, res, kind, id = null) {
  if (writeGuard(req, res)) return;
  if (!I || !N) return sendJson(res, 503, { error: 'instruction modules unavailable' });
  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.message });
  }
  const target = {};
  for (const k of ['customer', 'project', 'card']) {
    if (body[k] === undefined || body[k] === null || body[k] === '') continue;
    if (isUnsafeSegment(String(body[k]))) return sendJson(res, 400, { error: `${k} must be a plain id` });
    target[k] = String(body[k]);
  }
  try {
    let out;
    if (kind === 'instruction') {
      // Answers to a todo from the product owner come as { Q1: "..." } from a form; the
      // instruction keeps a readable text of them too, for Home's list and the team feed.
      const answers = body.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : undefined;
      let text = body.text;
      if (!text && answers) text = Object.entries(answers).filter(([, v]) => String(v ?? '').trim()).map(([k, v]) => `${k.replace(/^Q/, '')}. ${v}`).join('\n');
      if (!text && body.finish) text = 'Go with your suggestions.';
      out = I.submitInstruction({ text, action: body.action, mode: body.mode, answers, finish: body.finish === true, source: 'console', from: 'console', target }, { by: 'console' });
    } else if (kind === 'accept') {
      out = I.applyInstruction(id, { by: 'console', override: { ...target, action: body.action || undefined } });
    } else if (kind === 'reject') {
      out = I.rejectInstruction(id, { by: 'console', reason: body.reason ? String(body.reason).slice(0, 300) : '' });
    } else if (kind === 'settings') {
      out = N.setSettings({ email: body.email || {}, inbound: body.inbound || {} });
    } else if (kind === 'test') {
      out = N.queueTest('console');
    }
    broadcast('home', { kind });
    if (target.customer && target.project) broadcast('board', { customer: target.customer, project: target.project });
    return sendJson(res, 200, { ok: true, result: out });
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }
}

// ---------- sessions ----------
// Read-only mirror of Claude Code's own transcripts, via lib/session-tailer.mjs.
// This half is strictly additive: if the tailer module is missing or throws on
// start, `tailer` stays null, the endpoints degrade to empty, and the run-store
// half keeps serving.
let tailer = null;

function listSessions() {
  if (!tailer) return [];
  let sessions;
  try {
    sessions = tailer.getSessions();
  } catch {
    return [];
  }
  if (!Array.isArray(sessions)) return [];
  // Newest activity first; a missing/unparseable last_activity sorts last.
  return [...sessions].sort((a, b) => {
    const at = Date.parse(a?.last_activity ?? '') || 0;
    const bt = Date.parse(b?.last_activity ?? '') || 0;
    return bt - at;
  });
}

async function startTailer() {
  let createSessionTailer;
  try {
    ({ createSessionTailer } = await import('./lib/session-tailer.mjs'));
  } catch (e) {
    console.error(`session tailer unavailable (${e.message}); sessions endpoints will be empty`);
    return;
  }
  try {
    tailer = createSessionTailer({
      projectsRoot: PROJECTS_ROOT,
      onEvent: (ev) => broadcast('session', ev),
      onSessionUpdate: (summary) => broadcast('session-state', summary),
      logger: console,
    });
    // Awaited: start() is async, so an unawaited rejection would escape this
    // synchronous catch as a fatal unhandled rejection instead of degrading.
    await tailer.start();
  } catch (e) {
    // A tailer failure must never take the run-store half down with it.
    tailer = null;
    console.error(`session tailer failed to start: ${e.message}`);
  }
}

// ---------- SSE ----------
const sseClients = new Set();
// Byte offsets per events.jsonl so only lines written after startup are streamed.
const eventsOffsets = new Map();

function sseSend(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch { /* client already gone; close handler removes it */ }
}

function broadcast(event, data) {
  for (const res of sseClients) sseSend(res, event, data);
}

async function initEventsOffsets() {
  try {
    const entries = await fsp.readdir(STORE_ROOT, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const file = path.join(STORE_ROOT, e.name, 'events.jsonl');
      try {
        eventsOffsets.set(file, (await fsp.stat(file)).size);
      } catch { /* no events.jsonl yet for this run */ }
    }
  } catch { /* store root missing; watcher setup will complain instead */ }
}

async function streamNewEventLines(file, runId) {
  let size;
  try {
    size = (await fsp.stat(file)).size;
  } catch {
    return;
  }
  let offset = eventsOffsets.get(file) ?? 0;
  if (size < offset) offset = 0; // file truncated/rewritten: replay from the top
  if (size === offset) return;
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(size - offset);
    const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
    // Only consume complete lines: a trailing partial line (writer mid-flush)
    // stays in the file and is re-read once its newline lands, so split
    // appends are never dropped.
    const lastNl = bytesRead > 0 ? buf.lastIndexOf(0x0a, bytesRead - 1) : -1;
    if (lastNl === -1) return;
    eventsOffsets.set(file, offset + lastNl + 1);
    const chunk = stripBom(buf.toString('utf8', 0, lastNl + 1));
    for (const line of chunk.split('\n')) {
      const trimmed = line.replace(/\r$/, '').trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        broadcast('harness', obj);
      } catch { /* skip partial or malformed lines */ }
    }
  } catch { /* transient read failure; next change event retries */ } finally {
    if (fh) await fh.close().catch(() => {});
  }
  void runId;
}

const pendingChanges = new Set();
let debounceTimer = null;

async function processPendingChanges() {
  const changed = [...pendingChanges];
  pendingChanges.clear();
  for (const rel of changed) {
    const parts = rel.split(/[\\/]/).filter(Boolean);
    const base = parts[parts.length - 1];
    if (base === 'events.jsonl' && parts.length >= 2) {
      await streamNewEventLines(path.join(STORE_ROOT, rel), parts[0]);
    } else if (base === 'progress.json' && parts.length >= 2) {
      const progress = await readJson(path.join(STORE_ROOT, rel), {});
      broadcast('state', { run_id: parts[0], progress });
    } else if (base === '_dispatcher.json' || base === '_rate_limit.json') {
      broadcast('dispatcher', await buildDispatcher());
    } else if (rel === 'index.json' || base === 'index.json') {
      const index = await readJson(path.join(STORE_ROOT, 'index.json'), { active_run_id: null, runs: [] });
      broadcast('state', { run_id: null, progress: null, index });
    }
  }
}

const pendingBoards = new Set();
let boardTimer = null;

function startWorkspaceWatcher() {
  if (!W) return;
  try {
    fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
    fs.watch(WORKSPACE_ROOT, { recursive: true }, (_t, filename) => {
      if (!filename) return;
      // customers/<customer>/projects/<project>/board.json (or schedules.json, roles.json)
      const parts = filename.toString().split(/[\\/]/);
      if (parts.length === 5 && parts[0] === 'customers' && parts[2] === 'projects' && /^(board|schedules|roles)\.json$/.test(parts[4])) {
        pendingBoards.add(`${parts[1]}/${parts[3]}`);
      } else if (parts[parts.length - 1] === 'workspace.json' || (parts.length === 3 && parts[0] === 'customers' && parts[2] === 'customer.json') || parts[0] === 'backgrounds') {
        // customer.json carries the customer's floor; backgrounds/ holds the images
        pendingBoards.add('*');
      } else if (parts[0] === 'customers' && parts[parts.length - 1] === 'memory.json') {
        pendingBoards.add('memory');
      } else if (parts.length === 1 && parts[0] === 'looks.json') {
        pendingBoards.add('looks');
      } else if ((parts.length === 1 && /^(instructions|notifications)\.json$/.test(parts[0])) || (parts[0] === 'notifications' && parts[1] === 'outbox.json')) {
        pendingBoards.add('home');
      }
      if (boardTimer) clearTimeout(boardTimer);
      boardTimer = setTimeout(flushBoards, 200);
    });
  } catch (e) {
    console.error(`watch failed for ${WORKSPACE_ROOT}: ${e.message}`);
  }
}

function flushBoards() {
  boardTimer = null;
  for (const key of pendingBoards) {
    if (key === '*') broadcast('workspace', buildWorkspace());
    else if (key === 'looks') broadcast('looks', {});
    else if (key === 'home') broadcast('home', {});
    else if (key === 'memory') broadcast('memory', {});
    else {
      const [customer, project] = key.split('/');
      broadcast('board', { customer, project });
    }
  }
  pendingBoards.clear();
}

// Polling fallback for file systems that do not report changes (some Docker Desktop volume
// setups). It feeds the same pipeline the watcher does, so behaviour is identical.
const polled = new Map();
async function pollOnce() {
  let entries = [];
  try {
    entries = await fsp.readdir(STORE_ROOT, { withFileTypes: true });
  } catch {
    return;
  }
  const check = async (rel) => {
    try {
      const st = await fsp.stat(path.join(STORE_ROOT, rel));
      const sig = `${st.size}:${st.mtimeMs}`;
      if (polled.get(rel) !== sig) {
        const known = polled.has(rel);
        polled.set(rel, sig);
        if (known) pendingChanges.add(rel);
      }
    } catch { /* not there */ }
  };
  await check('index.json');
  await check('_dispatcher.json');
  await check('_rate_limit.json');
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    await check(path.join(e.name, 'events.jsonl'));
    await check(path.join(e.name, 'progress.json'));
  }
  // the workspace has its own always-on poll (pollWorkspace)
  if (pendingChanges.size) await processPendingChanges();
}

// The workspace is always polled as well as watched. Node's recursive fs.watch on Linux stops
// reporting changes in existing project folders once new folders appear under the root (a new
// customer or project), so boards edited by the chat or the dispatcher would go quiet in the
// console until a restart. A stat of a handful of small files every couple of seconds is
// cheap, and it feeds the same pipeline as the watcher.
async function pollWorkspace() {
  if (!W) return;
  const sigOf = async (rel) => {
    try {
      const st = await fsp.stat(path.join(WORKSPACE_ROOT, rel));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return null;
    }
  };
  const seen = async (key, rel, pending) => {
    const sig = await sigOf(rel);
    if (sig === null) return;
    if (polled.get(key) !== sig) {
      if (polled.has(key)) pendingBoards.add(pending);
      polled.set(key, sig);
    }
  };
  let ws;
  try {
    ws = W.loadWorkspace();
  } catch {
    return;
  }
  await seen('ws:workspace', 'workspace.json', '*');
  await seen('ws:looks', 'looks.json', 'looks');
  await seen('ws:instructions', 'instructions.json', 'home');
  await seen('ws:notify', 'notifications.json', 'home');
  await seen('ws:outbox', path.join('notifications', 'outbox.json'), 'home');
  for (const c of ws.customers || []) {
    await seen(`ws:cust:${c.id}`, path.join('customers', c.id, 'customer.json'), '*');
    await seen(`ws:mem:${c.id}`, path.join('customers', c.id, 'memory.json'), 'memory');
  }
  for (const p of ws.projects || []) {
    for (const f of ['board.json', 'schedules.json', 'roles.json']) {
      await seen(`ws:${p.customer}/${p.id}/${f}`, path.join('customers', p.customer, 'projects', p.id, f), `${p.customer}/${p.id}`);
    }
    await seen(`ws:mem:${p.customer}/${p.id}`, path.join('customers', p.customer, 'projects', p.id, 'memory.json'), 'memory');
  }
  if (pendingBoards.size) flushBoards();
}

function startWatcher() {
  try {
    fs.watch(STORE_ROOT, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;
      pendingChanges.add(filename.toString());
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        processPendingChanges().catch(() => {});
      }, 150);
    });
  } catch (e) {
    console.error(`watch failed for ${STORE_ROOT}: ${e.message}`);
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': hb\n\n');
    } catch { /* close handler cleans up */ }
  }
}, 25000).unref();

async function handleSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
  const [runs, roster] = await Promise.all([buildRuns(), buildRoster()]);
  // Burn is in-memory, but the plan label is only included if it was already cached:
  // a new client must never wait on a process spawn for its init snapshot.
  let usage = null;
  try {
    usage = snapshotUsage(tailer ? tailer.getBurn() : null);
  } catch {
    usage = null;
  }
  let dispatcher = null;
  try {
    dispatcher = await buildDispatcher();
  } catch {
    dispatcher = null;
  }
  sseSend(res, 'init', {
    runs: runs.runs,
    roster: roster.agents,
    active_run_id: runs.active_run_id,
    sessions: listSessions(),
    usage,
    dispatcher,
  });
}

// ---------- static ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.pck': 'application/octet-stream',
};

async function serveStatic(res, pathname) {
  let root = PUBLIC_DIR;
  let rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (pathname === '/world' || pathname.startsWith('/world/')) {
    root = WORLD_DIR;
    rel = pathname.replace(/^\/world\/?/, '') || 'index.html';
  }
  if (rel.split('/').some(isUnsafeSegment)) {
    return sendJson(res, 400, { error: 'invalid path' });
  }
  const file = path.join(root, ...rel.split('/'));
  let data;
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return sendJson(res, 404, { error: 'not found' });
    data = await fsp.readFile(file);
  } catch {
    return sendJson(res, 404, { error: 'not found' });
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  res.end(data);
}

// ---------- router ----------
const server = http.createServer(async (req, res) => {
  try {
    if (!hostAllowed(req)) return sendJson(res, 421, { error: 'host not allowed; set ALBERT_CONSOLE_ALLOWED_HOSTS' });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = url.pathname;

    if (pathname === '/events') return await handleSse(req, res);
    if (pathname === '/api/roster') return sendJson(res, 200, await buildRoster());
    if (pathname === '/api/runs') return sendJson(res, 200, await buildRuns());
    if (pathname === '/api/sessions') return sendJson(res, 200, { sessions: listSessions() });
    if (pathname === '/api/config') {
      return sendJson(res, 200, {
        world: fs.existsSync(path.join(WORLD_DIR, 'index.html')),
        workspace: !!W,
        trace: !!T,
        board_writes: BOARD_WRITES,
        looks: !!(W && L),
        brand: BRAND,
      });
    }
    // Loaded by index.html before anything renders, so the title and wordmark never flash
    // the old name. JSON escapes quotes; "<" is escaped too so no value can close the tag.
    if (pathname === '/brand.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(`window.AlbertBrand = ${JSON.stringify(BRAND).replace(/</g, '\\u003c')};\n`);
    }
    if (pathname === '/api/audit/agents') return sendJson(res, 200, { available: !!A, agents: auditAgentNames() });
    const auditM = pathname.match(/^\/api\/agents\/([^/]+)\/audit(\.md|\.json)?$/);
    if (auditM) {
      if (!A) return sendJson(res, 503, { error: 'audit module unavailable' });
      const name = decodeURIComponent(auditM[1]);
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(name)) return sendJson(res, 400, { error: 'invalid agent name' });
      let audit;
      try { audit = buildAudit(name, url.searchParams); } catch (e) { return sendJson(res, 400, { error: String(e.message || e) }); }
      if (auditM[2] === '.md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="audit-${name}.md"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(A.toMarkdown(audit));
      }
      if (auditM[2] === '.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="audit-${name}.json"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(JSON.stringify(audit, null, 2));
      }
      return sendJson(res, 200, audit);
    }
    if (pathname === '/api/workspace') return sendJson(res, 200, buildWorkspace());
    if (pathname === '/api/setup') return sendJson(res, 200, buildSetup());
    const custSettings = pathname.match(/^\/api\/customers\/([^/]+)\/settings$/);
    if (custSettings) {
      if (isUnsafeSegment(custSettings[1])) return sendJson(res, 400, { error: 'invalid path' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST customer settings' });
      const cust = decodeURIComponent(custSettings[1]);
      if (W && !W.getCustomer(cust)) return sendJson(res, 404, { error: `no such customer: ${cust}` });
      return await handleSettingsWrite(req, res, cust, null);
    }
    if (pathname === '/api/memory') return sendJson(res, 200, buildMemory());
    if (pathname === '/api/models') {
      if (req.method === 'POST') return await handleModelsWrite(req, res, false);
      return sendJson(res, 200, buildModels());
    }
    if (pathname === '/api/models/test') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST to test the Ollama address' });
      return await handleModelsWrite(req, res, true);
    }
    if (pathname === '/api/playbooks') return sendJson(res, 200, buildPlaybooks());
    const custMemory = pathname.match(/^\/api\/customers\/([^/]+)\/memory$/);
    if (custMemory) {
      if (isUnsafeSegment(custMemory[1])) return sendJson(res, 400, { error: 'invalid path' });
      if (!W || !W.readMemory) return sendJson(res, 503, { error: 'workspace module unavailable' });
      const cust = decodeURIComponent(custMemory[1]);
      if (!W.getCustomer(cust)) return sendJson(res, 404, { error: `no such customer: ${cust}` });
      if (req.method === 'POST') return await handleMemoryWrite(req, res, cust, null);
      return sendJson(res, 200, memoryView(cust, null));
    }
    const custGoals = pathname.match(/^\/api\/customers\/([^/]+)\/goals$/);
    if (custGoals) {
      if (isUnsafeSegment(custGoals[1])) return sendJson(res, 400, { error: 'invalid path' });
      if (!W || !W.readGoals) return sendJson(res, 503, { error: 'workspace module unavailable' });
      const cust = decodeURIComponent(custGoals[1]);
      if (!W.getCustomer(cust)) return sendJson(res, 404, { error: `no such customer: ${cust}` });
      if (req.method === 'POST') return await handleGoalsWrite(req, res, cust, null);
      return sendJson(res, 200, { goals: W.readGoals(cust) });
    }
    if (pathname === '/api/looks') {
      if (!W || !L) return sendJson(res, 503, { error: 'looks module unavailable' });
      return sendJson(res, 200, buildLooks());
    }
    const lookMatch = pathname.match(/^\/api\/looks\/([^/]+)$/);
    if (lookMatch) {
      if (!W || !L) return sendJson(res, 503, { error: 'looks module unavailable' });
      if (isUnsafeSegment(lookMatch[1])) return sendJson(res, 400, { error: 'invalid path' });
      const agent = decodeURIComponent(lookMatch[1]);
      if (req.method === 'POST' || req.method === 'PUT') return await handleLookWrite(req, res, agent);
      if (!L.isAgentName(agent)) return sendJson(res, 400, { error: 'invalid agent name' });
      return sendJson(res, 200, { agent, look: L.effectiveLooks(W.readLooks(), [agent])[agent] });
    }
    if (pathname === '/api/backgrounds') {
      if (!W || !L) return sendJson(res, 503, { error: 'workspace module unavailable' });
      let images = [];
      try {
        images = (await fsp.readdir(W.backgroundsDir())).filter((f) => {
          try { L.backgroundImageName(f); return true; } catch { return false; }
        }).sort();
      } catch { images = []; }
      return sendJson(res, 200, { presets: L.BACKGROUND_PRESETS, palette: L.PALETTE, images, folder: 'backgrounds/ in the workspace' });
    }
    const bgImage = pathname.match(/^\/api\/backgrounds\/([^/]+)$/);
    if (bgImage) {
      if (!W) return sendJson(res, 503, { error: 'workspace module unavailable' });
      return await serveBackground(res, bgImage[1]);
    }
    if (pathname === '/api/project-folders') return sendJson(res, 200, listProjectFolders());
    if (pathname === '/api/customers') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST a customer; GET /api/workspace lists them' });
      return await handleSetupWrite(req, res, 'customer');
    }
    const newProject = pathname.match(/^\/api\/customers\/([^/]+)\/projects$/);
    if (newProject) {
      if (isUnsafeSegment(newProject[1])) return sendJson(res, 400, { error: 'invalid path' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST a project' });
      return await handleSetupWrite(req, res, 'project', decodeURIComponent(newProject[1]));
    }
    const custBg = pathname.match(/^\/api\/customers\/([^/]+)\/background$/);
    if (custBg) {
      if (!W) return sendJson(res, 503, { error: 'workspace module unavailable' });
      if (isUnsafeSegment(custBg[1])) return sendJson(res, 400, { error: 'invalid path' });
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST a background' });
      return await handleBackgroundWrite(req, res, decodeURIComponent(custBg[1]), null);
    }
    if (pathname === '/api/dispatcher') return sendJson(res, 200, await buildDispatcher());
    // Home: one overview of customers, projects, what needs you, who is working, spend,
    // alerts, notifications and instructions.
    // The Office: every project as a room and who is in it (the Godot office's bird's-eye view).
    if (pathname === '/api/office') {
      if (!O) return sendJson(res, 503, { error: 'office module unavailable' });
      try {
        return sendJson(res, 200, O.buildOffice({ dispatcher: await buildDispatcher() }));
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    // One room up close: the board in lanes, the roles a card may ask for, and the team feed.
    const teamMatch = pathname.match(/^\/api\/office\/([^/]+)\/([^/]+)$/);
    if (teamMatch) {
      if (!O || !O.teamDetail) return sendJson(res, 503, { error: 'office module unavailable' });
      if (isUnsafeSegment(teamMatch[1]) || isUnsafeSegment(teamMatch[2])) return sendJson(res, 400, { error: 'invalid path' });
      try {
        const d = O.teamDetail(decodeURIComponent(teamMatch[1]), decodeURIComponent(teamMatch[2]), { dispatcher: await buildDispatcher() });
        return d ? sendJson(res, 200, { ...d, writable: BOARD_WRITES }) : sendJson(res, 404, { error: 'no such project' });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (pathname === '/api/home') {
      if (!H) return sendJson(res, 503, { error: 'home module unavailable' });
      try {
        return sendJson(res, 200, { ...H.buildHome({ dispatcher: await buildDispatcher() }), writable: BOARD_WRITES });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (pathname === '/api/instructions') {
      if (req.method !== 'POST') return sendJson(res, 200, { instructions: I ? I.listInstructions({ limit: 100 }) : [] });
      return await handleHomeWrite(req, res, 'instruction');
    }
    const instrMatch = pathname.match(/^\/api\/instructions\/(I-[A-Za-z0-9]+)\/(accept|reject)$/);
    if (instrMatch) {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST' });
      return await handleHomeWrite(req, res, instrMatch[2], instrMatch[1]);
    }
    if (pathname === '/api/notifications/settings') {
      if (req.method !== 'POST') return sendJson(res, 200, N ? N.readSettings() : {});
      return await handleHomeWrite(req, res, 'settings');
    }
    if (pathname === '/api/notifications/test') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST' });
      return await handleHomeWrite(req, res, 'test');
    }
    // Tokens and estimated cost per customer, project, tier and day, plus the budgets and
    // pause switches the dispatcher checks before starting a card.
    if (pathname === '/api/costs') {
      if (!C) return sendJson(res, 503, { error: 'cost module unavailable' });
      const days = Math.min(90, Math.max(7, Number(url.searchParams.get('days')) || 30));
      try {
        return sendJson(res, 200, { ...C.costReport({ days }), controls_writable: BOARD_WRITES });
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    }
    if (pathname === '/api/costs/controls') {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST spend controls' });
      return await handleSpendWrite(req, res);
    }

    const boardMatch = pathname.match(/^\/api\/customers\/([^/]+)\/projects\/([^/]+)(?:\/(.+))?$/);
    if (boardMatch) {
      const [, rawC, rawP, rest = 'board'] = boardMatch;
      if (isUnsafeSegment(rawC) || isUnsafeSegment(rawP)) return sendJson(res, 400, { error: 'invalid path' });
      const cust = decodeURIComponent(rawC);
      const proj = decodeURIComponent(rawP);
      if (req.method === 'POST' && rest === 'background') return await handleBackgroundWrite(req, res, cust, proj);
      if (req.method === 'POST' && rest === 'settings') return await handleSettingsWrite(req, res, cust, proj);
      if (rest === 'memory') {
        if (!W || !W.readMemory) return sendJson(res, 503, { error: 'workspace module unavailable' });
        if (!W.getProject(cust, proj)) return sendJson(res, 404, { error: 'no such project' });
        if (req.method === 'POST') return await handleMemoryWrite(req, res, cust, proj);
        const b = W.memoryBlock(cust, proj);
        return sendJson(res, 200, { ...memoryView(cust, proj), preview: { text: b.text, hash: b.hash, tokens: b.tokens, budget: b.budget, entries: b.entries, left_out: b.left_out } });
      }
      if (rest === 'playbooks') {
        if (!W || !W.readPlaybooks) return sendJson(res, 503, { error: 'workspace module unavailable' });
        if (!W.getProject(cust, proj)) return sendJson(res, 404, { error: 'no such project' });
        if (req.method === 'POST') return await handlePlaybookWrite(req, res, cust, proj);
        return sendJson(res, 200, playbookView(cust, proj));
      }
      if (rest === 'goals') {
        if (!W || !W.readGoals) return sendJson(res, 503, { error: 'workspace module unavailable' });
        if (!W.getProject(cust, proj)) return sendJson(res, 404, { error: 'no such project' });
        if (req.method === 'POST') return await handleGoalsWrite(req, res, cust, proj);
        return sendJson(res, 200, { goals: W.readGoals(cust, proj), effective: W.effectiveGoals(cust, proj) });
      }
      if (req.method === 'POST') return await handleBoardWrite(req, res, cust, proj, rest);
      if (rest !== 'board') return sendJson(res, 404, { error: 'not found' });
      const board = buildBoard(cust, proj);
      if (!board) return sendJson(res, 404, { error: 'no such project' });
      return sendJson(res, 200, board);
    }

    const traceMatch = pathname.match(/^\/api\/runs\/([^/]+)\/trace(\.otlp)?(?:\.json)?$/);
    if (traceMatch) {
      const rawId = traceMatch[1];
      if (isUnsafeSegment(rawId)) return sendJson(res, 400, { error: 'invalid path' });
      if (!T) return sendJson(res, 503, { error: 'trace module unavailable' });
      const id = decodeURIComponent(rawId);
      try {
        await fsp.stat(path.join(STORE_ROOT, id));
      } catch {
        return sendJson(res, 404, { error: 'run not found' });
      }
      const trace = T.traceForRun(id);
      return sendJson(res, 200, traceMatch[2] ? T.toOtlp(trace) : trace);
    }

    // Plan label + local burn. Fully isolated: the adapter degrades internally, this
    // catch is the belt to its braces, and either way nothing here can touch the run
    // store, the tailer or the stream.
    if (pathname === '/api/usage') {
      let usage;
      try {
        usage = await buildUsage(tailer ? tailer.getBurn() : null);
      } catch {
        usage = snapshotUsage(null);
      }
      return sendJson(res, 200, usage);
    }

    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch) {
      const rawId = sessionMatch[1];
      if (isUnsafeSegment(rawId)) return sendJson(res, 400, { error: 'invalid path' });
      const id = decodeURIComponent(rawId);
      let summary = null;
      try {
        summary = tailer ? tailer.getSession(id) : null;
      } catch {
        summary = null;
      }
      if (!summary) return sendJson(res, 404, { error: 'session not found' });
      // getSession() already attaches a capped, adapter-built events array.
      return sendJson(res, 200, summary);
    }

    const logMatch = pathname.match(/^\/api\/runs\/([^/]+)\/logs\/([^/]+)\/([^/]+)$/);
    if (logMatch) {
      const [, rawId, rawN, rawFile] = logMatch;
      if (isUnsafeSegment(rawId) || isUnsafeSegment(rawN) || isUnsafeSegment(rawFile)) {
        return sendJson(res, 400, { error: 'invalid path' });
      }
      const id = decodeURIComponent(rawId);
      const n = decodeURIComponent(rawN);
      const file = decodeURIComponent(rawFile);
      const logPath = path.join(STORE_ROOT, id, 'iterations', n, file);
      try {
        const text = await fsp.readFile(logPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(text);
      } catch {
        return sendJson(res, 404, { error: 'log not found' });
      }
    }

    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch) {
      const rawId = runMatch[1];
      if (isUnsafeSegment(rawId)) return sendJson(res, 400, { error: 'invalid path' });
      const detail = await buildRunDetail(decodeURIComponent(rawId));
      if (!detail) return sendJson(res, 404, { error: 'run not found' });
      return sendJson(res, 200, detail);
    }

    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });
    return serveStatic(res, pathname);
  } catch (e) {
    if (res.headersSent) {
      // Headers already went out (e.g. an SSE stream): a JSON 500 would throw
      // ERR_HTTP_HEADERS_SENT out of this catch and crash the process. Just end.
      try { res.end(); } catch { /* client already gone */ }
      return;
    }
    return sendJson(res, 500, { error: e.message });
  }
});

await initEventsOffsets();
startWatcher();
startWorkspaceWatcher();
if (W) {
  pollWorkspace().catch(() => {});
  setInterval(() => pollWorkspace().catch(() => {}), Math.max(POLL_MS || 2000, 1000)).unref();
}
if (POLL_MS > 0) {
  pollOnce().catch(() => {});
  setInterval(() => pollOnce().catch(() => {}), POLL_MS).unref();
}
server.listen(PORT, HOST, () => {
  console.log(
    `albert-console listening on http://${HOST}:${server.address().port} (store: ${STORE_ROOT}, projects: ${PROJECTS_ROOT}, workspace: ${WORKSPACE_ROOT}${BOARD_WRITES ? ', board writes on' : ''})`
  );
  // Started only once the socket is up, so a slow transcript scan cannot delay
  // the server becoming reachable. Not awaited (this callback is sync), so the
  // rejection path needs its own handler to stay non-fatal.
  startTailer().catch((e) => {
    tailer = null;
    console.error(`session tailer failed to start: ${e.message}`);
  });
});
