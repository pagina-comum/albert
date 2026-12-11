#!/usr/bin/env node
// world-scenario.mjs - play a scripted run into a run store, in real time, through the real
// _emit.mjs and _inbox.mjs CLIs. It exists to show (and record) what the console and the
// Albert World look like while a run works: planning, parallel producers, critics walking
// over, a failed verify and an escalation, a chat message and its reply, a usage-limit sleep
// and its resume, a PR, cleanup and done.
//
//   node tools/world-scenario.mjs <store-root> [--run <id>] [--speed 1.5] [--project <path>] [--delay <s>]
//
// --delay waits that many seconds after registering the run and before the story starts, so a
// world opened with --run=<id> (or a recorder) can attach first.
//
// Point a console at the same store (node console/server.mjs --store <store-root> ...) and open
// the TRACE or WORLD tab before starting it. Never point it at your real store: it registers a
// demo run and makes it the active one.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RUNTIME = join(dirname(fileURLToPath(import.meta.url)), "..", "harness", "runtime");

function args(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i];
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

const { pos, flags } = args(process.argv.slice(2));
if (!pos[0]) {
  process.stderr.write("usage: node tools/world-scenario.mjs <store-root> [--run <id>] [--speed 1.5] [--project <path>]\n");
  process.exit(1);
}
process.env.ALBERT_STORE_ROOT = pos[0];
const RUN = flags.run || "run-live-demo";
const SPEED = Number(flags.speed) || 1;
const S = await import(pathToFileURL(join(RUNTIME, "_store.mjs")).href);

const sleep = (s) => new Promise((r) => setTimeout(r, (s * 1000) / SPEED));

function cli(mod, argv) {
  const r = spawnSync(process.execPath, [join(RUNTIME, mod), ...argv], { encoding: "utf8", env: process.env });
  if (r.status !== 0) throw new Error(`${mod} ${argv.slice(0, 3).join(" ")}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

const emit = (type, actor, target, summary, extra = []) => cli("_emit.mjs", [RUN, type, actor, target, summary, ...extra]);
const start = (span, parent, type, actor, target, summary, task) =>
  cli("_emit.mjs", ["span", "start", RUN, type, actor, target, summary, "--span", span, ...(parent ? ["--parent", parent] : []), ...(task ? ["--task", task] : [])]);
const end = (span, result, summary) => cli("_emit.mjs", ["span", "end", RUN, span, "--result", result, "--summary", summary]);
const think = (actor, task, text) => emit("thought", actor, task, text, ["--task", task]);
let tokens = 0;
const spend = (n) => {
  tokens += n;
  S.setRunStatus(RUN, "running", { iteration: 1, tokens_spent: tokens, budget: { max_tokens: 3000000, max_iterations: 30 } });
};

// --- set the stage ---------------------------------------------------------------------------
const project = flags.project || "/projects/acme-store";
S.registerRun(RUN, { projectPath: project, status: "running" });
const dir = S.runDir(RUN);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "goal.md"), "# Goal: Harden checkout\n\nIdempotent payment retries, an order history page, a conversion report and a canary deploy.\n");
writeFileSync(join(dir, "tasks.json"), JSON.stringify({ tasks: [
  { id: "T1", title: "Idempotent payment retries", role: "worker", passes: false },
  { id: "T2", title: "Order history page", role: "designer", passes: false },
  { id: "T3", title: "Checkout conversion report", role: "data-scientist", passes: false },
  { id: "T4", title: "Canary deploy config", role: "devops", passes: false },
] }, null, 2));
spend(0);
process.stdout.write(`playing ${RUN} into ${pos[0]} at ${SPEED}x\n`);
if (flags.delay) await new Promise((r) => setTimeout(r, Number(flags.delay) * 1000));

// --- the story ---------------------------------------------------------------------------------
emit("run.started", "controller", "run", "Run started: harden checkout");
start("w1", null, "wake", "controller", "run", "Wake 1");
await sleep(1.5);

start("pl", "w1", "planner.run", "loop-planner", "plan", "Planning the goal into tasks");
await sleep(1);
think("loop-planner", "plan", "Four independent tasks: retries, history page, report, canary.");
await sleep(3);
end("pl", "ok", "4 tasks, 1 chunk");
spend(42000);
start("c1", "w1", "chunk.run", "controller", "chunk-a", "Chunk A: 4 tasks in parallel");
await sleep(1);

const producers = [
  ["T1", "loop-worker", "sonnet", "Writing the idempotency test first so the retry path is pinned down."],
  ["T2", "loop-designer", "sonnet", "Checking the order table at 375px: it needs to stack."],
  ["T3", "loop-data-scientist", "sonnet", "Joining checkout events to orders to get a clean funnel."],
  ["T4", "loop-devops", "haiku", "Canary at 5% with an error-rate gate before promotion."],
];
for (const [task, actor, tier, thought] of producers) {
  start(`p.a.${task}.${tier}`, "c1", "producer.run", actor, task, `${task} on ${tier}`, task);
  await sleep(0.6);
  think(actor, task, thought);
  await sleep(0.8);
}
spend(180000);
await sleep(3);

// T4 finishes first and sails through its critics.
end("p.a.T4.haiku", "ok", "T4 produced: canary config");
await sleep(1);
start("v.a.T4", "c1", "verify.run", "loop-verifier-dev", "T4", "Verify T4: dry-run the deploy", "T4");
await sleep(1);
think("loop-verifier-dev", "T4", "Dry-running the canary against staging.");
await sleep(3);
end("v.a.T4", "ok", "T4 verified");
spend(30000);

// T1 fails verification and escalates to opus.
end("p.a.T1.sonnet", "ok", "T1 produced: retry wrapper");
await sleep(1);
start("v.a.T1", "c1", "verify.run", "loop-verifier-dev", "T1", "Verify T1: run the payment tests", "T1");
await sleep(1);
think("loop-verifier-dev", "T1", "The retry path swallows a 409; the double-charge test fails.");
await sleep(3);
end("v.a.T1", "fail", "T1 failed: 409 swallowed on retry");
await sleep(1.5);
emit("task.escalated", "controller", "T1", "T1 escalated sonnet -> opus after a failed verify", ["--task", "T1"]);
start("p.a.T1.opus", "c1", "producer.run", "loop-worker", "T1", "T1 on opus (escalated)", "T1");
await sleep(1);
think("loop-worker", "T1", "Escalated to opus: making the 409 path return the original charge.");
spend(120000);
await sleep(2);

// You ask something in the chat; A.L.B.E.R.T. answers between steps.
const msgFile = cli("_inbox.mjs", ["write", RUN, "--type", "steer", "--text", "Ship T2 before T3 please", "--from", "user"]);
await sleep(3);
const pending = JSON.parse(cli("_inbox.mjs", ["list", RUN]));
if (pending[0]) cli("_inbox.mjs", ["reply", RUN, pending[0].file || pending[0].filename || msgFile, "--text", "Done: T2 goes to QA first, T3 waits."]);
await sleep(2);

// T2 goes through QA, who walks to the designer's desk.
end("p.a.T2.sonnet", "ok", "T2 produced: order history page");
await sleep(1);
start("q.a.T2", "c1", "qa.run", "loop-qa", "T2", "QA T2 in the browser", "T2");
await sleep(1);
think("loop-qa", "T2", "Desktop and mobile screenshots look right; checking keyboard focus.");
await sleep(3);
end("q.a.T2", "ok", "T2 passed QA");
spend(60000);

// The usage limit hits; everyone sleeps, then the run resumes the same chunk.
const wake = new Date(Date.now() + 90000 / SPEED).toISOString();
S.setRunStatus(RUN, "sleeping", { tokens_spent: tokens, rate_limit: { wake_at: wake } });
emit("run.sleeping", "controller", "run", "Usage limit reached: sleeping until the reset", [JSON.stringify({ wake_at: wake })]);
await sleep(7);
S.setRunStatus(RUN, "running", { rate_limit: null });
emit("run.resumed", "dispatcher", "run", "Limit window reset: resuming chunk A");
await sleep(2);

end("p.a.T1.opus", "ok", "T1 produced on opus");
await sleep(1);
start("v.a.T1.2", "c1", "verify.run", "loop-verifier-dev", "T1", "Re-verify T1", "T1");
start("g.a.T1.code-reviewer", "c1", "gate.run", "code-reviewer", "T1", "Review T1", "T1");
await sleep(1);
think("code-reviewer", "T1", "Retry key is derived from the cart id; no new dependency. Good.");
await sleep(3);
end("v.a.T1.2", "ok", "T1 verified");
end("g.a.T1.code-reviewer", "ok", "T1 approved");
spend(90000);

end("p.a.T3.sonnet", "ok", "T3 produced: funnel report");
await sleep(1);
start("g.a.T3.skeptic", "c1", "gate.run", "loop-skeptic-research", "T3", "Challenge the T3 numbers", "T3");
await sleep(1);
think("loop-skeptic-research", "T3", "Is the drop at payment real or a tracking gap? Checking raw events.");
await sleep(3.5);
end("g.a.T3.skeptic", "ok", "T3 numbers hold");
spend(50000);

emit("pr.opened", "controller", "run", "PR #42 opened: harden checkout");
await sleep(2.5);
start("k.a", "c1", "cleanup.run", "loop-cleanup", "worktrees", "Removing merged worktrees");
start("s.a", "c1", "scribe.run", "loop-scribe", "docs", "Writing the changelog entry");
await sleep(3);
end("k.a", "ok", "worktrees cleaned");
end("s.a", "ok", "changelog written");
end("c1", "ok", "Chunk A done");
end("w1", "ok", "Wake 1 done");
spend(20000);
S.setRunStatus(RUN, "done");
emit("run.done", "controller", "run", "Run done: 4 of 4 tasks pass, PR #42 ready");
process.stdout.write("scenario finished\n");
