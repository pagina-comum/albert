#!/usr/bin/env node
// _instruct.mjs - instructions from people to Albert, from the console's Home, an email or the
// command line. Zero dependencies. One log, instructions.json in the workspace, newest last.
//
// An instruction is text plus a target and an action:
//   backlog   a new card in the project's BACKLOG (the product team or you plan it later)
//   ready     a new card in READY, so the dispatcher starts it on its next tick
//   answer    an answer to a card, usually one in NEEDS YOU: kept as a note on the card and
//             handed to the card's run as an inbox message; a run paused at a checkpoint resumes
//   steer     a steer for a card's running run (inbox message, no resume)
//
// Who may apply what:
//   - The console applies its own instructions at once (it is you, at the keyboard).
//   - An email reply to a notification, carrying the card's signed reference, is applied at
//     once as an answer (_notify.mjs checks the signature and the sender).
//   - Any other email becomes PENDING and waits until someone accepts it on Home, choosing
//     the project and the action. Email senders can be forged; a click in the console cannot.
// The console never writes the run store: answers and steers are queued here ("delivery":
// pending) and the dispatcher writes them into the run's inbox on its next tick.
//
// CLI:  node _instruct.mjs list | add <customer> <project> --text "..." [--action backlog|ready]
//       node _instruct.mjs accept <id> [--customer c --project p --action backlog|ready] | reject <id>

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appendRunEvent, readJsonOr, readProgress, setRunStatus, updateJson } from "./_store.mjs";
import * as W from "./_workspace.mjs";

export const ACTIONS = ["backlog", "ready", "answer", "steer"];
export const SOURCES = ["console", "email", "chat", "cli"];
const KEEP = 300;
const HERE = dirname(fileURLToPath(import.meta.url));

const file = () => join(W.root(), "instructions.json");

export function readInstructions() {
  const r = readJsonOr(file(), null);
  return Array.isArray(r?.items) ? r.items : [];
}

/** Newest first. */
export function listInstructions({ limit = 50, status = null } = {}) {
  return readInstructions().filter((i) => !status || i.status === status).slice(-limit).reverse();
}

function save(fn) {
  let out;
  updateJson(file(), { items: [] }, (doc) => {
    const items = Array.isArray(doc?.items) ? doc.items : [];
    out = fn(items);
    // Keep pending ones however old; trim the oldest finished ones.
    while (items.length > KEEP) {
      const i = items.findIndex((x) => x.status !== "pending");
      if (i < 0) break;
      items.splice(i, 1);
    }
    return { items };
  });
  return out;
}

function titleOf(text) {
  const first = String(text).trim().split(/\n/)[0].replace(/\s+/g, " ");
  return first.length > 90 ? `${first.slice(0, 87)}...` : first;
}

function cleanTarget(t = {}) {
  const out = {};
  for (const k of ["customer", "project", "card"]) if (t[k]) out[k] = String(t[k]).slice(0, 120);
  return out;
}

/**
 * Record an instruction; with apply: true it is applied straight away. Returns the stored
 * instruction (status pending, applied, rejected or failed). An email already recorded under
 * the same Message-ID returns the earlier record, so a re-fetched message is not applied twice.
 */
export function submitInstruction(input = {}, { by = "console", apply = true } = {}) {
  const text = String(input.text || "").trim().slice(0, 4000);
  if (!text) throw new Error("an instruction needs text");
  const action = input.action || "backlog";
  if (!ACTIONS.includes(action)) throw new Error(`action must be one of ${ACTIONS.join(", ")}`);
  const source = SOURCES.includes(input.source) ? input.source : "console";
  const messageId = input.message_id ? String(input.message_id).slice(0, 300) : null;
  if (messageId) {
    const seen = readInstructions().find((i) => i.message_id === messageId);
    if (seen) return seen;
  }
  const item = {
    id: `I-${Date.now().toString(36)}${randomBytes(2).toString("hex")}`,
    ts: new Date().toISOString(),
    source,
    from: String(input.from || (source === "console" ? "console" : "unknown")).slice(0, 200),
    subject: input.subject ? String(input.subject).slice(0, 200) : null,
    text,
    action,
    target: cleanTarget(input.target),
    status: input.status === "rejected" ? "rejected" : "pending",
    result: input.result ? String(input.result).slice(0, 300) : null,
    message_id: messageId,
  };
  save((items) => items.push(item));
  if (apply && item.status === "pending") return applyInstruction(item.id, { by });
  return item;
}

function patchItem(id, fn) {
  return save((items) => {
    const it = items.find((x) => x.id === id);
    if (!it) throw new Error(`no such instruction ${id}`);
    fn(it);
    return { ...it };
  });
}

/**
 * Apply a pending instruction. `override` lets the person accepting an email pick the project,
 * the action or the card. Failures are recorded on the instruction and also thrown.
 */
export function applyInstruction(id, { by = "console", override = {} } = {}) {
  const it = readInstructions().find((x) => x.id === id);
  if (!it) throw new Error(`no such instruction ${id}`);
  if (it.status !== "pending") throw new Error(`${id} is already ${it.status}`);
  const action = override.action || it.action;
  if (!ACTIONS.includes(action)) throw new Error(`action must be one of ${ACTIONS.join(", ")}`);
  const target = { ...it.target, ...cleanTarget(override) };
  const author = W.AUTHORS.includes(by) && by !== "dispatcher" ? by : "user";
  try {
    if (!target.customer || !target.project || !W.getProject(target.customer, target.project)) {
      throw new Error("choose an existing customer and project");
    }
    let result;
    let delivery = null;
    if (action === "backlog" || action === "ready") {
      const card = W.addCard(target.customer, target.project, {
        title: titleOf(it.text),
        goal: it.text,
        column: action,
        initiator: "human",
        labels: it.source === "email" ? ["email"] : [],
        note: it.source === "email" ? `from an email by ${it.from}` : undefined,
      }, { by: author });
      target.card = card.id;
      result = `card ${card.id} added to ${action === "ready" ? "READY" : "BACKLOG"}`;
    } else {
      if (!target.card) throw new Error("choose the card to answer or steer");
      const card = W.getCard(target.customer, target.project, target.card);
      if (!card) throw new Error(`no such card ${target.card}`);
      const label = action === "answer" ? "Answer" : "Steer";
      W.addCardNote(target.customer, target.project, card.id, `${label}${it.source === "email" ? ` (email from ${it.from})` : ""}: ${it.text}`, { by: author });
      const runId = card.active_run_id || null;
      if (runId) delivery = { run_id: runId, type: action === "answer" ? "info" : "steer", resume: action === "answer", status: "pending" };
      else if (action === "steer") throw new Error(`${card.id} has no running run to steer`);
      result = runId ? `noted on ${card.id}; goes to run ${runId} on the dispatcher's next tick` : `noted on ${card.id} (no run is attached)`;
    }
    return patchItem(id, (x) => {
      Object.assign(x, { status: "applied", action, target, result, applied_at: new Date().toISOString(), applied_by: author, delivery });
    });
  } catch (e) {
    patchItem(id, (x) => {
      // A pending email stays pending when the person accepting it made a choice we refused,
      // so they can pick again; anything else is recorded as failed.
      if (it.source === "email" && by !== "email") x.result = e.message;
      else Object.assign(x, { status: "failed", result: e.message });
    });
    throw e;
  }
}

export function rejectInstruction(id, { by = "console", reason = "" } = {}) {
  return patchItem(id, (x) => {
    if (x.status !== "pending") throw new Error(`${id} is already ${x.status}`);
    Object.assign(x, { status: "rejected", result: String(reason || `rejected by ${by}`).slice(0, 300), applied_at: new Date().toISOString() });
  });
}

/**
 * Runner side: write queued answers and steers into their runs' inboxes (through _inbox.mjs,
 * which owns the inbox write discipline) and resume a run paused at a checkpoint.
 */
export function deliverPending({ log = () => {}, inboxScript = join(HERE, "_inbox.mjs") } = {}) {
  const due = readInstructions().filter((i) => i.delivery?.status === "pending");
  let delivered = 0;
  for (const it of due) {
    const runId = it.delivery.run_id;
    let status = "delivered";
    let note = null;
    try {
      if (!existsSync(inboxScript)) throw new Error("_inbox.mjs is missing next to _instruct.mjs");
      execFileSync(process.execPath, [inboxScript, "write", runId, "--type", it.delivery.type, "--text", it.text, "--from", it.from || "user"], { stdio: ["ignore", "ignore", "pipe"], timeout: 15000 });
      const progress = readProgress(runId);
      if (it.delivery.resume && progress?.status === "checkpoint") {
        setRunStatus(runId, "running");
        appendRunEvent(runId, { type: "run.resumed", actor: "user", target: "run", summary: `resumed by an answer (${it.source})` });
        note = "run resumed";
      }
      delivered += 1;
    } catch (e) {
      status = "failed";
      note = String(e.stderr || e.message).split("\n")[0].slice(0, 200);
      log(`instruction ${it.id} to ${runId}: ${note}`);
    }
    patchItem(it.id, (x) => {
      x.delivery = { ...x.delivery, status, at: new Date().toISOString(), note };
    });
  }
  return delivered;
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    else pos.push(argv[i]);
  }
  return { pos, flags };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parseArgs(rest);
  const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");
  try {
    if (cmd === "list") out(listInstructions({ limit: Number(flags.limit) || 50, status: flags.status || null }));
    else if (cmd === "add" && pos.length >= 2) out(submitInstruction({ text: flags.text, action: flags.action || "backlog", source: "cli", from: "cli", target: { customer: pos[0], project: pos[1], card: flags.card } }, { by: "user" }));
    else if (cmd === "accept" && pos[0]) out(applyInstruction(pos[0], { by: "user", override: { customer: flags.customer, project: flags.project, action: flags.action, card: flags.card } }));
    else if (cmd === "reject" && pos[0]) out(rejectInstruction(pos[0], { by: "user", reason: flags.reason }));
    else {
      process.stderr.write('usage: node _instruct.mjs list | add <customer> <project> --text "..." [--action backlog|ready|answer|steer --card ID] | accept <id> [--customer c --project p --action a] | reject <id>\n');
      process.exit(1);
    }
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
