#!/usr/bin/env node
// _audit.mjs - everything Amalia's own records say about one agent, in one place: who it is
// (its definition file, system prompt, tools, model, skills, each with a content hash so you
// can tell which version was in force), where it works (customers, projects, runs), what was
// asked of it and by whom, what it asked of others, what it reported, and how it went.
// Zero dependencies, read-only.
//
// Sources, all written by Amalia herself:
//   definition  <claude-dir>/agents/<name>.md (front matter + body = the system prompt); for
//               the orchestrator "albert", skills/albert/SKILL.md plus the chunk-exec workflow
//   skills      the agent's front-matter `skills:` list, resolved to skills/<skill>/SKILL.md
//   runs        <store>/<run>/events.jsonl (spans and instant events), tasks.json (the task
//               brief: description, role, tier, verify commands, expectation, dependencies),
//               project.json, progress.json, card.json (the customer, project and board card
//               the dispatcher launched the run for)
//
// What it does NOT contain, by design: prompt text and replies from Claude Code transcripts.
// Those hold full user prompts and tool output from every project on the machine, and the
// console's transcript adapter is built so that none of it can leave (see
// console/lib/transcript-adapter.mjs). The request an agent got is shown as the task brief
// the executor built its prompt from, and the template that wrapped it is identified by the
// hash of chunk-exec.js.
//
// CLI:  node _audit.mjs <agent> [--run <id>] [--days N] [--customer c] [--project p] [--json]
//       Prints a Markdown report (or JSON with --json).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeDir, isSafeSegment, readJsonOr, stripBom, storeRoot } from "./_store.mjs";
import { parseEvents } from "./_trace.mjs";
import * as W from "./_workspace.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ORCHESTRATOR = "albert";
const ALIASES = new Set(["albert", "controller", "chief", "orchestrator"]);
const MAX_ROWS = 500;
const MAX_PROMPT = 200_000;

/** The orchestrator appears as controller, chief or albert in events; one name for all. */
export function canonActor(a) {
  if (a == null || a === "") return "";
  const s = String(a);
  return ALIASES.has(s) ? ORCHESTRATOR : s;
}

// Agents, skills and workflows are installed into Claude Code's config dir (<claude-dir>/agents,
// /skills, /workflows). Run from the repo, the harness folder beside runtime/ has the same layout.
function harnessDirs(opts = {}) {
  const claude = claudeDir();
  const pick = (given, installed, repo) => given || (existsSync(installed) ? installed : repo);
  return {
    agents: pick(opts.agentsDir, join(claude, "agents"), join(HERE, "..", "agents")),
    skills: pick(opts.skillsDir, join(claude, "skills"), join(HERE, "..", "skills")),
    workflows: pick(opts.workflowsDir, join(claude, "workflows"), join(HERE, "..", "workflows")),
  };
}

function fileFacts(path) {
  try {
    const buf = readFileSync(path);
    const st = statSync(path);
    return { file: path, sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length, modified: st.mtime.toISOString(), text: stripBom(buf.toString("utf8")) };
  } catch {
    return null;
  }
}

/** Splits a Markdown file into its YAML-ish front matter (flat keys, simple lists) and body. */
export function parseDefinition(text) {
  const src = stripBom(String(text || ""));
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  let listKey = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const item = raw.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      meta[listKey].push(item[1].trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    const kv = raw.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, k, v] = kv;
    if (v === "") {
      meta[k] = [];
      listKey = k;
    } else {
      meta[k] = v.trim().replace(/^["']|["']$/g, "");
      listKey = null;
    }
  }
  return { meta, body: m[2] };
}

// tools may be written "Read, Edit" or as a flow list "[Read, Edit]"
const asList = (v) => (Array.isArray(v) ? v : typeof v === "string" && v ? v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean) : []);

/** The agent's definition: identity, system prompt, tools, model, declared skills, file hash. */
export function definitionOf(name, opts = {}) {
  const dirs = harnessDirs(opts);
  const isOrch = name === ORCHESTRATOR;
  const facts = isOrch ? fileFacts(join(dirs.skills, "albert", "SKILL.md")) : fileFacts(join(dirs.agents, `${name}.md`));
  if (!facts) return { found: false, kind: isOrch ? "orchestrator" : "agent", file: null };
  const { meta, body } = parseDefinition(facts.text);
  const other = {};
  for (const [k, v] of Object.entries(meta)) if (!["name", "description", "tools", "model", "skills"].includes(k)) other[k] = v;
  return {
    found: true,
    kind: isOrch ? "orchestrator" : "agent",
    file: facts.file,
    sha256: facts.sha256,
    bytes: facts.bytes,
    modified: facts.modified,
    name: meta.name || name,
    description: meta.description || "",
    model: meta.model || (isOrch ? "session" : "inherit"),
    tools: asList(meta.tools),
    skills_declared: asList(meta.skills),
    other,
    system_prompt: body.length > MAX_PROMPT ? body.slice(0, MAX_PROMPT) + "\n[truncated]" : body,
  };
}

/** Skills the agent loads: its declared list; the orchestrator is the /albert skill itself. */
export function skillsOf(def, opts = {}) {
  const dirs = harnessDirs(opts);
  const names = def.kind === "orchestrator" ? ["albert"] : def.skills_declared || [];
  return names.map((s) => {
    if (!isSafeSegment(s)) return { name: s, found: false };
    const f = fileFacts(join(dirs.skills, s, "SKILL.md"));
    if (!f) return { name: s, found: false };
    const { meta } = parseDefinition(f.text);
    return { name: s, found: true, file: f.file, sha256: f.sha256, modified: f.modified, description: meta.description || "" };
  });
}

/** The workflow whose templates wrap every producer, verifier, gate and QA brief. */
export function executorOf(opts = {}) {
  const f = fileFacts(join(harnessDirs(opts).workflows, "chunk-exec.js"));
  if (!f) return null;
  return { file: f.file, sha256: f.sha256, modified: f.modified };
}

function readTasks(dir) {
  const t = readJsonOr(join(dir, "tasks.json"), null);
  const list = Array.isArray(t) ? t : t && Array.isArray(t.tasks) ? t.tasks : [];
  const out = new Map();
  for (const x of list) if (x && x.id) out.set(String(x.id), x);
  return out;
}

// The brief as the executor reads it (chunk-exec Load phase): the same fields, named.
function brief(task) {
  if (!task) return null;
  const v = task.verify || {};
  return {
    id: String(task.id),
    title: task.title || null,
    description: task.description || task.title || "",
    role: task.role || null,
    model: task.model || null,
    chunk: task.chunk || null,
    status: task.status || null,
    depends_on: Array.isArray(task.depends_on) ? task.depends_on : [],
    verify_commands: Array.isArray(v.commands) ? v.commands : [],
    expect: v.expect || null,
    gates: Array.isArray(v.gates) ? v.gates : [],
    kind: v.kind || task.kind || null,
  };
}

const RESULT_RE = /\b(PASS|FAIL|BLOCKED)\b/;
const REQUEST_RE = /\.dispatched$|\.requested$|^chat\.msg$/;

/** Owner of a run from the workspace: a board card that lists it, else the project whose folder matches. */
export function workspaceOwner() {
  const byRun = new Map();
  let projects = [];
  try {
    projects = W.loadWorkspace().projects || [];
    for (const p of projects) {
      for (const c of W.readBoard(p.customer, p.id).cards || []) {
        for (const id of [c.active_run_id, ...(Array.isArray(c.run_ids) ? c.run_ids : [])]) {
          if (typeof id === "string" && id) byRun.set(id, { customer: p.customer, project: p.id });
        }
      }
    }
  } catch { /* no workspace */ }
  return (runId, dir) => {
    if (byRun.has(runId)) return byRun.get(runId);
    const pj = readJsonOr(join(dir, "project.json"), {});
    const base = pj.project_path ? basename(String(pj.project_path).replace(/\\/g, "/")) : "";
    const p = base && projects.find((x) => x.path && basename(String(x.path).replace(/\\/g, "/")) === base);
    return p ? { customer: p.customer, project: p.id } : null;
  };
}

/**
 * The audit of one agent across the run store.
 * opts: run (one run id), days (only events this recent), customer, project (only runs they
 * own), owner(runId, dir) -> {customer, project} | null (the console passes its own), now.
 */
export function auditAgent(name, opts = {}) {
  const agent = canonActor(name);
  if (!agent || !isSafeSegment(agent)) throw new Error("invalid agent name");
  const now = opts.now || Date.now();
  const since = opts.days ? now - Number(opts.days) * 86400000 : null;
  const def = definitionOf(agent, opts);
  const audit = {
    agent,
    generated_at: new Date(now).toISOString(),
    filters: { run: opts.run || null, days: opts.days ? Number(opts.days) : null, customer: opts.customer || null, project: opts.project || null },
    definition: def,
    skills: def.found ? skillsOf(def, opts) : [],
    executor: executorOf(opts),
    where: { customers: [], runs: [] },
    requests_in: [],
    requests_out: [],
    reports: [],
    narration: [],
    tools: {},
    outcomes: { ok: 0, fail: 0, blocked: 0, rate_limited: 0, open: 0, pass_reports: 0, fail_reports: 0 },
    privacy: "Prompt text and replies from Claude Code transcripts are not stored or shown. A request is the task brief the executor built the agent's prompt from; the template is chunk-exec.js at the hash above.",
  };
  const owner = opts.owner || workspaceOwner();
  const root = storeRoot();
  let runIds = [];
  try {
    runIds = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith(".")).map((d) => d.name);
  } catch { /* no store yet */ }
  if (opts.run) runIds = runIds.filter((r) => r === opts.run);
  const custMap = new Map();

  for (const runId of runIds) {
    const dir = join(root, runId);
    let text = "";
    try { text = readFileSync(join(dir, "events.jsonl"), "utf8"); } catch { continue; }
    const events = parseEvents(text);
    const card = readJsonOr(join(dir, "card.json"), null);
    const own = (card && card.customer ? { customer: card.customer, project: card.project } : null) || owner(runId, dir);
    if (opts.customer && (!own || own.customer !== opts.customer)) continue;
    if (opts.project && (!own || own.project !== opts.project)) continue;
    const tasks = readTasks(dir);
    const projectJson = readJsonOr(join(dir, "project.json"), {});
    const progress = readJsonOr(join(dir, "progress.json"), {});
    const spanActor = new Map();
    const ends = new Map();
    for (const e of events) {
      if (e.span_id && e.phase === "start") spanActor.set(e.span_id, canonActor(e.actor));
      if (e.span_id && e.phase === "end") ends.set(e.span_id, e);
    }
    // a dispatch to the agent followed by its own span for the same task is one request
    const ranTasks = new Set(events.filter((e) => e.phase === "start" && canonActor(e.actor) === agent && e.task_id).map((e) => String(e.task_id)));
    const inRun = { in: 0, out: 0, first: null, last: null };
    const seen = (ts) => {
      if (!inRun.first || ts < inRun.first) inRun.first = ts;
      if (!inRun.last || ts > inRun.last) inRun.last = ts;
    };
    const base = (e) => ({ ts: e.ts || null, run_id: runId, customer: own ? own.customer : null, project: own ? own.project : null, type: e.type || null, span_id: e.span_id || null, summary: e.summary || "" });
    const endOf = (sid) => {
      const end = ends.get(sid);
      return end ? { status: end.span_status || end.result || "ok", duration_ms: end.duration_ms ?? null, result_summary: end.summary || "" } : { status: "open", duration_ms: null, result_summary: "" };
    };
    const taskFor = (e) => brief(tasks.get(String(e.task_id || "")) || tasks.get(String(e.target || "")));

    for (const e of events) {
      const ts = e.ts ? Date.parse(e.ts) : NaN;
      if (since && !(ts >= since)) continue;
      const actor = canonActor(e.actor);
      const target = canonActor(e.target);
      if (e.phase === "end") continue;
      if (e.phase === "start") {
        const parentActor = e.parent_id ? spanActor.get(e.parent_id) || "" : "";
        if (actor === agent) {
          // a step inside its own work (the orchestrator's chunk under its wake) is not a request
          if (parentActor === agent) continue;
          const from = parentActor || (agent === ORCHESTRATOR ? "dispatcher" : ORCHESTRATOR);
          const r = Object.assign(base(e), { from, parent_span: e.parent_id || null, task: taskFor(e) }, endOf(e.span_id));
          audit.requests_in.push(r);
          audit.outcomes[r.status in audit.outcomes ? r.status : "ok"]++;
          inRun.in++;
          seen(e.ts);
        } else if (parentActor === agent) {
          audit.requests_out.push(Object.assign(base(e), { to: actor, task: taskFor(e) }, endOf(e.span_id)));
          inRun.out++;
          seen(e.ts);
        }
        continue;
      }
      // instant events
      if (actor === agent && e.type === "thought") {
        audit.narration.push(base(e));
        seen(e.ts);
      } else if (actor === agent && e.type === "tool.used") {
        const tool = String(e.tool || e.target || "tool");
        audit.tools[tool] = (audit.tools[tool] || 0) + 1;
      } else if (actor === agent && target && target !== agent) {
        const row = Object.assign(base(e), { to: target, task: taskFor(e) });
        if (REQUEST_RE.test(String(e.type))) {
          audit.requests_out.push(row);
          inRun.out++;
        } else {
          audit.reports.push(row);
          const m = String(e.summary || "").match(RESULT_RE);
          if (m) audit.outcomes[m[1] === "PASS" ? "pass_reports" : "fail_reports"]++;
        }
        seen(e.ts);
      } else if (target === agent && actor !== agent && REQUEST_RE.test(String(e.type)) && !(e.task_id && ranTasks.has(String(e.task_id)))) {
        // only asks count as requests in; a verdict sent to it is the sender's report
        audit.requests_in.push(Object.assign(base(e), { from: actor || "unknown", task: taskFor(e), status: "sent", duration_ms: null, result_summary: "" }));
        inRun.in++;
        seen(e.ts);
      }
    }
    if (inRun.in || inRun.out) {
      audit.where.runs.push({
        run_id: runId,
        customer: own ? own.customer : null,
        project: own ? own.project : null,
        project_path: projectJson.project_path || null,
        status: progress.status || null,
        card: card && card.card ? { id: card.card.id || null, title: card.card.title || null, initiator: card.card.initiator || null } : null,
        // the project memory the run was given (goal.md "Project memory"), by hash and entry ids
        memory: card && card.memory ? { hash: card.memory.hash || null, entries: (card.memory.entries || []).map((x) => (x.scope === "customer" ? `customer:${x.id}` : x.id)), tokens: card.memory.tokens || 0 } : null,
        requests_in: inRun.in,
        requests_out: inRun.out,
        first: inRun.first,
        last: inRun.last,
      });
      if (own) {
        if (!custMap.has(own.customer)) custMap.set(own.customer, new Map());
        const pm = custMap.get(own.customer);
        const p = pm.get(own.project) || { project: own.project, runs: 0, last: null };
        p.runs++;
        if (!p.last || (inRun.last && inRun.last > p.last)) p.last = inRun.last;
        pm.set(own.project, p);
      }
    }
  }
  const byTs = (a, b) => String(b.ts || "").localeCompare(String(a.ts || ""));
  for (const k of ["requests_in", "requests_out", "reports", "narration"]) audit[k] = audit[k].sort(byTs).slice(0, MAX_ROWS);
  audit.where.runs.sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
  audit.where.customers = [...custMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([customer, pm]) => ({ customer, projects: [...pm.values()].sort((a, b) => a.project.localeCompare(b.project)) }));
  audit.totals = {
    runs: audit.where.runs.length,
    customers: audit.where.customers.length,
    projects: audit.where.customers.reduce((n, c) => n + c.projects.length, 0),
    requests_in: audit.requests_in.length,
    requests_out: audit.requests_out.length,
    reports: audit.reports.length,
    thoughts: audit.narration.length,
  };
  return audit;
}

const fence = (s) => "````\n" + String(s || "").replace(/````/g, "` ` ` `") + "\n````";
const cell = (s) => String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** A Markdown report of an audit, for review, tickets or an audit trail. */
export function toMarkdown(a) {
  const d = a.definition;
  const L = [];
  L.push(`# Agent audit: ${a.agent}`, "");
  L.push(`Generated ${a.generated_at}. Filters: ${Object.entries(a.filters).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}.`, "");
  L.push("## Identity", "");
  if (!d.found) L.push("No definition file found for this agent.", "");
  else {
    L.push(`- **Kind:** ${d.kind}`, `- **Description:** ${d.description}`, `- **Model:** ${d.model}`, `- **Tools:** ${d.tools.join(", ") || "(inherits all)"}`);
    L.push(`- **Definition:** \`${d.file}\`, sha256 \`${d.sha256}\`, modified ${d.modified}`);
    for (const [k, v] of Object.entries(d.other || {})) L.push(`- **${k}:** ${Array.isArray(v) ? v.join(", ") : v}`);
    L.push("", "### Skills", "");
    if (!a.skills.length) L.push("No skills declared.");
    for (const s of a.skills) L.push(s.found ? `- **${s.name}**: ${s.description} (\`${s.file}\`, sha256 \`${s.sha256}\`)` : `- **${s.name}**: not found`);
    if (a.executor) L.push("", `Briefs are wrapped by the executor template \`${a.executor.file}\`, sha256 \`${a.executor.sha256}\`.`);
    L.push("", "### System prompt", "", fence(d.system_prompt), "");
  }
  L.push("## Where it works", "");
  if (!a.where.customers.length) L.push("No customer or project recorded for its runs.");
  for (const c of a.where.customers) L.push(`- **${c.customer}**: ${c.projects.map((p) => `${p.project} (${p.runs} run${p.runs === 1 ? "" : "s"})`).join(", ")}`);
  L.push("", "| Run | Customer | Project | Status | Card | Memory | In | Out | Last |", "|---|---|---|---|---|---|---|---|---|");
  for (const r of a.where.runs) L.push(`| ${r.run_id} | ${cell(r.customer)} | ${cell(r.project)} | ${cell(r.status)} | ${cell(r.card ? `${r.card.id} ${r.card.title || ""} (${r.card.initiator || "human"})` : "")} | ${cell(r.memory ? `${r.memory.hash} (${r.memory.entries.length}: ${r.memory.entries.join(" ")})` : "")} | ${r.requests_in} | ${r.requests_out} | ${cell(r.last)} |`);
  L.push("", "## What was asked of it", "", "| When | Run | From | Task | Request | Outcome | Duration |", "|---|---|---|---|---|---|---|");
  for (const r of a.requests_in) {
    const t = r.task;
    const req = t ? `${t.description}${t.verify_commands.length ? ` · verify: ${t.verify_commands.join(" && ")}` : ""}${t.expect ? ` · expect: ${t.expect}` : ""}` : r.summary;
    L.push(`| ${cell(r.ts)} | ${r.run_id} | ${cell(r.from)} | ${cell(t ? t.id : "")} | ${cell(req)} | ${cell(r.status)}${r.result_summary ? `: ${cell(r.result_summary)}` : ""} | ${r.duration_ms != null ? Math.round(r.duration_ms / 1000) + "s" : ""} |`);
  }
  L.push("", "## What it asked of others", "", "| When | Run | To | Kind | Summary | Outcome |", "|---|---|---|---|---|---|");
  for (const r of a.requests_out) L.push(`| ${cell(r.ts)} | ${r.run_id} | ${cell(r.to)} | ${cell(r.type)} | ${cell(r.summary)} | ${cell(r.status || "")} |`);
  L.push("", "## What it reported", "", "| When | Run | To | Kind | Summary |", "|---|---|---|---|---|");
  for (const r of a.reports) L.push(`| ${cell(r.ts)} | ${r.run_id} | ${cell(r.to)} | ${cell(r.type)} | ${cell(r.summary)} |`);
  if (a.narration.length) {
    L.push("", "## Narration", "");
    for (const n of a.narration) L.push(`- ${n.ts} (${n.run_id}): ${n.summary}`);
  }
  if (Object.keys(a.tools).length) L.push("", "## Tools used", "", ...Object.entries(a.tools).map(([k, v]) => `- ${k}: ${v}`));
  if (a.sessions && a.sessions.length) {
    L.push("", "## Claude Code sessions that dispatched it", "", "| Session | Project | Dispatches | Last | Model |", "|---|---|---|---|---|");
    for (const s of a.sessions) L.push(`| ${s.session_id} | ${cell(s.project)} | ${s.count} | ${cell(s.last_seen)} | ${cell(s.model)} |`);
  }
  const o = a.outcomes;
  L.push("", "## Outcomes", "", `ok ${o.ok}, fail ${o.fail}, blocked ${o.blocked}, rate limited ${o.rate_limited}, still open ${o.open}; reports with PASS ${o.pass_reports}, with FAIL ${o.fail_reports}.`);
  L.push("", `_${a.privacy}_`, "");
  return L.join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const args = process.argv.slice(2);
  const name = args.find((x) => !x.startsWith("--"));
  const flag = (k) => {
    const i = args.indexOf(`--${k}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (!name) {
    console.error("usage: node _audit.mjs <agent> [--run <id>] [--days N] [--customer c] [--project p] [--json]");
    process.exit(2);
  }
  try {
    const a = auditAgent(name, { run: flag("run"), days: flag("days"), customer: flag("customer"), project: flag("project") });
    process.stdout.write(args.includes("--json") ? JSON.stringify(a, null, 2) + "\n" : toMarkdown(a));
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
