#!/usr/bin/env node
// _cli.mjs - the `albert` command: one entry point over the runtime modules.
//
//   albert run "<goal>" --project <folder> [--customer <id>] [--title T] [--priority 1-5]
//   albert status
//   albert ws <workspace command ...>        (see: albert ws help)
//   albert dispatch run|once|status|resume <run-id>
//   albert trace <run-id> [--otlp | --push <endpoint>]
//   albert limits check|record|status|clear ...
//
// `albert run` is the shortest path from a goal to a running agent team: it creates the
// customer and project on first use (project folder relative to the projects directory) and
// puts a READY card on the board, which the dispatcher launches on its next tick. The Docker
// runner puts this on PATH, so: docker compose exec runner albert run "..." --project shop

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULES = { ws: "_workspace.mjs", dispatch: "_dispatch.mjs", trace: "_trace.mjs", limits: "_limits.mjs" };

const HELP = `usage:
  albert run "<goal>" --project <folder> [--customer <id>] [--title T] [--priority 1-5] [--column ready|backlog]
  albert status
  albert ws <command ...>            customers, projects, cards, schedules, triggers
  albert dispatch run|once|status|resume <run-id>
  albert trace <run-id> [--otlp | --push <endpoint>]
  albert limits check|record|status|clear ...`;

/** Hand the remaining argv to a module's own CLI, unchanged. */
function passthrough(mod, argv) {
  const r = spawnSync(process.execPath, [join(HERE, mod), ...argv], { stdio: "inherit" });
  return r.status ?? 1;
}

function flagsOf(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      flags[a.slice(2)] = next === undefined || next.startsWith("--") ? "true" : argv[++i];
    } else pos.push(a);
  }
  return { pos, flags };
}

// Workspace ids are folder names; derive one from a project folder like "My Shop" -> "my-shop".
export function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || "project";
}

export async function quickRun(goal, { project, customer = "local", title, priority, column = "ready" } = {}) {
  const W = await import(pathToFileURL(join(HERE, "_workspace.mjs")).href);
  if (!goal) throw new Error('albert run needs a goal: albert run "<goal>" --project <folder>');
  if (!project) throw new Error("albert run needs --project <folder> (relative to the projects directory, or absolute)");
  const cust = slug(customer);
  if (!W.getCustomer(cust)) W.addCustomer(cust, { name: customer });
  // Reuse a project already registered for this folder (or with this id) before making one.
  const ws = W.loadWorkspace();
  const known = ws.projects.find((p) => p.customer === cust && (p.path === project || p.id === project))
    || ws.projects.find((p) => p.path === project || `${p.customer}/${p.id}` === project);
  const proj = known || W.addProject(cust, slug(basename(project)), { path: project });
  const dir = W.projectPath(proj);
  if (!dir || !existsSync(dir)) throw new Error(`project folder not found: ${dir} (projects directory: ${W.projectsRoot()})`);
  const card = W.addCard(proj.customer, proj.id, {
    title: title || goal.replace(/\s+/g, " ").slice(0, 80),
    goal,
    priority,
    column,
  }, { by: "user" });
  return { customer: proj.customer, project: proj.id, card };
}

async function status() {
  const { readJsonOr, storeRoot } = await import(pathToFileURL(join(HERE, "_store.mjs")).href);
  const W = await import(pathToFileURL(join(HERE, "_workspace.mjs")).href);
  const d = readJsonOr(join(storeRoot(), "_dispatcher.json"), null);
  const lines = [];
  if (!d) lines.push("dispatcher: never ran");
  else {
    const age = Math.round((Date.now() - Date.parse(d.updated_at || 0)) / 1000);
    lines.push(`dispatcher: last tick ${age}s ago, ${(d.children || []).length} wake(s) running${d.paused ? `, NOT LAUNCHING (${d.paused.reason})` : ""}`);
    if (d.rate_limit && !d.rate_limit.expired) lines.push(`usage limit: no new runs until ${d.rate_limit.wake_at || d.rate_limit.resets_at}`);
  }
  for (const p of W.loadWorkspace().projects) {
    const cards = W.readBoard(p.customer, p.id).cards;
    const count = (c) => cards.filter((x) => x.column === c).length;
    lines.push(`${p.customer}/${p.id}: ready ${count("ready")}, in progress ${count("in_progress")}, review ${count("review")}, needs you ${count("needs_you")}, blocked ${count("blocked")}, done ${count("done")}`);
    for (const c of cards.filter((x) => x.column === "needs_you")) lines.push(`  needs you: ${c.id} ${c.title}: ${c.ask || ""}`);
  }
  process.stdout.write(lines.join("\n") + "\n");
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (MODULES[cmd]) return passthrough(MODULES[cmd], rest);
  if (cmd === "run") {
    const { pos, flags } = flagsOf(rest);
    const r = await quickRun(pos.join(" "), { project: flags.project, customer: flags.customer || "local", title: flags.title, priority: flags.priority, column: flags.column || "ready" });
    process.stdout.write(`${r.card.id} on ${r.customer}/${r.project} is ${r.card.column.toUpperCase()}; the dispatcher launches it on its next tick.\n`);
    return 0;
  }
  if (cmd === "status") {
    await status();
    return 0;
  }
  process.stderr.write(HELP + "\n");
  return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(e.message + "\n");
      process.exit(1);
    },
  );
}
