#!/usr/bin/env node
// _prs.mjs - the pull requests Amalia's runs open, watched on GitHub, and the commands you
// send about them by email. Zero dependencies.
//
// Watch: for each project with the GitHub integration on (a repository and GH_TOKEN), the
// runner lists recent pull requests, keeps those whose branch is a run's branch
// (harness/<run-id> or harness/<run-id>-<chunk>), reads their checks, and records them on the
// card (W.setCardPullRequests). _notify.mjs turns that into email: opened, CI failed, merged.
//
// Commands: a reply to one of those emails carries a signed reference to the card and the
// pull request. Its first line is the command:
//   APPROVE (or MERGE, LGTM)   merge it, if it is open, not a draft, and no check failed or
//                              is still running; the project must not leave merging to runs
//   CLOSE                      close it without merging
//   FIX                        send it back to the team: make the failing checks pass
//   anything else              review feedback: posted on the pull request, and handed to
//                              the card's run (or a new run that updates the same branch)
// Email senders can be forged, so a command is only queued when the sender is allowed, the
// receiving server says the sender authenticated, and the reference's signature is valid
// (_notify.mjs ingest). The runner then carries it out here and records the result on Home.
//
// Env: GH_TOKEN | GITHUB_TOKEN, ALBERT_GITHUB_API, ALBERT_PR_POLL_SECONDS (120),
//      ALBERT_MERGE_METHOD (squash | merge | rebase)
import { pathToFileURL } from "node:url";
import * as I from "./_instruct.mjs";
import * as W from "./_workspace.mjs";

const TIMEOUT_MS = 20000;
const BRANCH_PREFIX = "harness/";
const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
const MERGE_METHODS = ["squash", "merge", "rebase"];

export function configFromEnv(env = process.env) {
  return {
    api: (env.ALBERT_GITHUB_API || "https://api.github.com").replace(/\/+$/, ""),
    token: env.GH_TOKEN || env.GITHUB_TOKEN || "",
    pollSeconds: Math.max(30, Number(env.ALBERT_PR_POLL_SECONDS) || 120),
    mergeMethod: MERGE_METHODS.includes(env.ALBERT_MERGE_METHOD) ? env.ALBERT_MERGE_METHOD : "squash",
  };
}

async function gh(cfg, fetchImpl, path, { method = "GET", body } = {}) {
  const res = await fetchImpl(`${cfg.api}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "amalia-runner",
      ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = "";
    try { msg = JSON.parse(text).message || ""; } catch { msg = text.slice(0, 120); }
    const e = new Error(`GitHub ${res.status}${msg ? `: ${String(msg).slice(0, 160)}` : ""}`);
    e.status = res.status;
    throw e;
  }
  return text ? JSON.parse(text) : null;
}

/** The card and run a branch belongs to: harness/<run-id> or harness/<run-id>-<chunk>. */
export function cardForBranch(cards, branch) {
  if (!String(branch || "").startsWith(BRANCH_PREFIX)) return null;
  const rest = branch.slice(BRANCH_PREFIX.length);
  for (const card of cards) {
    // longest run id first, so a run id that prefixes another cannot steal its branches
    const runs = [...(card.run_ids || [])].sort((a, b) => b.length - a.length);
    const run = runs.find((r) => rest === r || rest.startsWith(`${r}-`));
    if (run) return { card, run };
  }
  return null;
}

/** One word for a commit's checks: failure, pending, success, or none. */
export function summarizeChecks(runs) {
  const list = Array.isArray(runs) ? runs : [];
  if (!list.length) return { checks: "none", failed: [] };
  const failed = list.filter((r) => r.status === "completed" && FAILED.has(r.conclusion)).map((r) => r.name);
  if (failed.length) return { checks: "failure", failed };
  if (list.some((r) => r.status !== "completed")) return { checks: "pending", failed: [] };
  return { checks: "success", failed: [] };
}

function projectsWithGithub() {
  const out = [];
  for (const p of W.loadWorkspace().projects || []) {
    const conf = W.readIntegrations(p.customer, p.id).github;
    if (conf?.enabled && conf.repository) out.push({ p, repo: conf.repository });
  }
  return out;
}

/** Look at one project's recent pull requests and record the ones its runs opened. */
export async function watchProject(p, repo, { config = configFromEnv(), fetchImpl = globalThis.fetch } = {}) {
  const board = W.readBoard(p.customer, p.id);
  const pulls = await gh(config, fetchImpl, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=30`);
  const byCard = new Map();
  for (const pr of Array.isArray(pulls) ? pulls : []) {
    const hit = cardForBranch(board.cards, pr.head?.ref);
    if (!hit) continue;
    const state = pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : "open";
    let checks = { checks: "none", failed: [] };
    if (state === "open" && pr.head?.sha) {
      const known = (hit.card.prs || []).find((x) => x.number === pr.number);
      // checks only change while the pull request is open; skip the call when nothing moved
      if (known && known.head_sha === pr.head.sha && known.checks !== "pending" && known.updated === pr.updated_at) checks = { checks: known.checks, failed: known.failed_checks || [] };
      else {
        const cr = await gh(config, fetchImpl, `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`);
        checks = summarizeChecks(cr?.check_runs);
      }
    }
    const rec = {
      number: pr.number, repository: repo, url: pr.html_url, title: pr.title, branch: pr.head.ref, base: pr.base?.ref || "",
      run_id: hit.run, state, draft: !!pr.draft, checks: checks.checks, failed_checks: checks.failed, head_sha: pr.head?.sha || null,
      merged_at: pr.merged_at || null, updated: pr.updated_at || null,
    };
    if (!byCard.has(hit.card.id)) byCard.set(hit.card.id, []);
    byCard.get(hit.card.id).push(rec);
  }
  for (const [id, prs] of byCard) W.setCardPullRequests(p.customer, p.id, id, prs);
  return [...byCard.values()].reduce((n, l) => n + l.length, 0);
}

/** The runner's per-tick call: watch every GitHub project when due. Never throws. */
export async function watchDue({ now = Date.now(), state = {}, config = configFromEnv(), fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  if (!config.token) return state;
  if (now - Date.parse(state.last_watch_at || 0) < config.pollSeconds * 1000) return state;
  const next = { ...state, last_watch_at: new Date(now).toISOString(), last_error: null };
  for (const { p, repo } of projectsWithGithub()) {
    try {
      await watchProject(p, repo, { config, fetchImpl });
    } catch (e) {
      next.last_error = `${p.customer}/${p.id}: ${e.message}`;
      log(`pull request watch ${p.customer}/${p.id}: ${e.message}`);
    }
  }
  return next;
}

// --- commands ------------------------------------------------------------------------------

/** The command in a reply: its first non-empty line decides. */
export function parseCommand(text) {
  const body = String(text || "").trim();
  const first = (body.split(/\r?\n/).find((l) => l.trim()) || "").trim();
  const rest = body.slice(body.indexOf(first) + first.length).trim();
  if (/^(approve[d]?|merge|lgtm|ship it)\b[.!]?$/i.test(first)) return { command: "merge", text: rest };
  if (/^(close|reject)\b[.!]?$/i.test(first)) return { command: "close", text: rest };
  if (/^(fix|retry)\b/i.test(first)) return { command: "fix", text: body.replace(/^(fix|retry)\b[:.!]?\s*/i, "") };
  return { command: "feedback", text: body };
}

function findPr(card, number) {
  return (card.prs || []).find((x) => x.number === number) || null;
}

// The next run should push to the pull request's branch; the feedback goes with it.
function sendBack(target, card, pr, feedback, from) {
  const { customer, project } = target;
  const note = `Feedback on pull request #${pr.number} (email): ${feedback}`;
  if (card.active_run_id && ["in_progress", "review", "needs_you"].includes(card.column)) {
    // a live run gets it in its inbox, as an answer (a run paused at a checkpoint resumes)
    const it = I.submitInstruction({ text: `${note}\nPush the fix to ${pr.branch}; do not open a new pull request.`, action: "answer", source: "email", from, target: { customer, project, card: card.id } }, { by: "email", apply: true });
    return `sent to run ${card.active_run_id} (${it.result || it.status})`;
  }
  W.setUpdatePr(customer, project, card.id, pr);
  if (card.column === "done") {
    W.moveCard(customer, project, card.id, "ready", { by: "email", note });
    return `${card.id} reopened in READY: the next run updates #${pr.number}`;
  }
  W.addCardNote(customer, project, card.id, note, { by: "email" });
  if (["backlog", "blocked"].includes(card.column)) W.moveCard(customer, project, card.id, "ready", { by: "email" });
  return `${card.id} is in READY: the next run updates #${pr.number}`;
}

/** Carry out one command. Returns the result text; throws with a reason it was refused. */
export async function runCommand(target, cmd, { config = configFromEnv(), fetchImpl = globalThis.fetch, from = "email" } = {}) {
  const { customer, project, card: cardId, pr: number } = target;
  const card = W.getCard(customer, project, cardId);
  if (!card) throw new Error(`no such card ${cardId}`);
  const pr = findPr(card, number);
  if (!pr) throw new Error(`#${number} is not one of ${cardId}'s pull requests`);
  const repo = pr.repository;
  const needToken = () => {
    if (!config.token) throw new Error("GH_TOKEN is not set in the runner, so it cannot act on GitHub");
  };
  if (cmd.command === "merge") {
    needToken();
    const goals = W.effectiveGoals(customer, project);
    if (goals.delivery.merge === "auto_on_signoff") throw new Error("this project merges on sign-off by the team; merge it on GitHub if you want to merge now");
    const live = await gh(config, fetchImpl, `/repos/${repo}/pulls/${number}`);
    if (live.merged_at) return `#${number} was already merged`;
    if (live.state !== "open") throw new Error(`#${number} is ${live.state}`);
    if (live.draft) throw new Error(`#${number} is a draft`);
    if (live.mergeable === false) throw new Error(`#${number} has conflicts with ${live.base?.ref || "its base"}; reply FIX to have the team resolve them`);
    const cr = await gh(config, fetchImpl, `/repos/${repo}/commits/${live.head.sha}/check-runs?per_page=100`);
    const sum = summarizeChecks(cr?.check_runs);
    if (sum.checks === "failure") throw new Error(`checks failed on #${number} (${sum.failed.join(", ")}); reply FIX to send it back`);
    if (sum.checks === "pending") throw new Error(`checks are still running on #${number}; approve again when they finish`);
    await gh(config, fetchImpl, `/repos/${repo}/pulls/${number}/merge`, { method: "PUT", body: { merge_method: config.mergeMethod, sha: live.head.sha } });
    W.setCardPullRequests(customer, project, cardId, [{ ...pr, state: "merged", merged_at: new Date().toISOString() }]);
    W.addCardNote(customer, project, cardId, `Pull request #${number} merged (${config.mergeMethod}), approved by email`, { by: "email" });
    return `#${number} merged into ${live.base?.ref || "its base"}`;
  }
  if (cmd.command === "close") {
    needToken();
    await gh(config, fetchImpl, `/repos/${repo}/pulls/${number}`, { method: "PATCH", body: { state: "closed" } });
    W.setCardPullRequests(customer, project, cardId, [{ ...pr, state: "closed" }]);
    W.addCardNote(customer, project, cardId, `Pull request #${number} closed by email${cmd.text ? `: ${cmd.text}` : ""}`, { by: "email" });
    return `#${number} closed`;
  }
  const feedback = cmd.command === "fix"
    ? `Make the failing checks on #${number} pass${pr.failed_checks.length ? ` (${pr.failed_checks.join(", ")})` : ""}, and resolve any conflict with ${pr.base || "the base branch"}.${cmd.text ? ` ${cmd.text}` : ""}`
    : cmd.text;
  if (!feedback) throw new Error("the reply had no text");
  if (config.token) {
    // on GitHub too, so the pull request's history shows it; the sender's address is not posted
    await gh(config, fetchImpl, `/repos/${repo}/issues/${number}/comments`, { method: "POST", body: { body: `Feedback sent to Amalia by email:\n\n> ${feedback.slice(0, 3000).replace(/\n/g, "\n> ")}` } }).catch(() => {});
  }
  return sendBack({ customer, project }, card, pr, feedback, from);
}

/** The runner's per-tick call: carry out queued email commands. Never throws. */
export async function processCommands({ config = configFromEnv(), fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  let n = 0;
  for (const it of I.readInstructions().filter((x) => x.action === "pr" && x.status === "queued")) {
    let patch;
    try {
      const result = await runCommand(it.target, { command: it.pr_command, text: it.text }, { config, fetchImpl, from: it.from });
      patch = { status: "applied", result, applied_at: new Date().toISOString(), applied_by: "email" };
    } catch (e) {
      patch = { status: "failed", result: String(e.message).slice(0, 300) };
      log(`email command ${it.id}: ${e.message}`);
    }
    I.patchInstruction(it.id, (x) => Object.assign(x, patch));
    n += 1;
  }
  return n;
}

async function main(argv) {
  const [cmd, a, b] = argv;
  if (cmd === "watch") {
    for (const { p, repo } of projectsWithGithub()) {
      if (a && `${p.customer}/${p.id}` !== a) continue;
      process.stdout.write(`${p.customer}/${p.id} ${repo}: ${await watchProject(p, repo)} pull request(s)\n`);
    }
  } else if (cmd === "process") {
    process.stdout.write(`${await processCommands({ log: (m) => process.stderr.write(m + "\n") })} command(s)\n`);
  } else if (cmd === "parse") {
    process.stdout.write(JSON.stringify(parseCommand([a, b].filter(Boolean).join("\n"))) + "\n");
  } else {
    process.stderr.write("usage: node _prs.mjs watch [customer/project] | process | parse <text>\n");
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  });
}
