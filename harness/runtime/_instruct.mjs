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
//   po        a message to the Product Owner: queued here, and the runner hands it to a
//             headless product owner (_product.mjs) that writes backlog cards, or, when the
//             request is vague or you asked it to ("ask me first"), a todo for you with its
//             questions and orientation. mode: auto (it decides), questions (ask me first),
//             plan (write the backlog; used when your answers go back to it).
// An answer to a questions card (a todo from the product owner) fills in its answers; when
// none is left open, the answers go back to the product owner as a "plan" message.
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

export const ACTIONS = ["backlog", "ready", "answer", "steer", "po"];
export const PO_MODES = ["auto", "questions", "plan"];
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
    mode: action === "po" ? (PO_MODES.includes(input.mode) ? input.mode : "auto") : undefined,
    answers: cleanAnswers(input.answers),
    finish: input.finish === true || input.finish === "true" || undefined,
    status: input.status === "rejected" ? "rejected" : "pending",
    result: input.result ? String(input.result).slice(0, 300) : null,
    message_id: messageId,
  };
  save((items) => items.push(item));
  if (apply && item.status === "pending") return applyInstruction(item.id, { by });
  return item;
}

/**
 * A command about a pull request, from an email reply (APPROVE, CLOSE, FIX or feedback). It is
 * queued here, never applied in place: the runner carries it out on GitHub (_prs.mjs
 * processCommands) and records the result. _notify.mjs has already checked the sender, the
 * sender's authentication and the signed reference.
 */
export const PR_COMMANDS = ["merge", "close", "fix", "feedback"];
export function queueCommand(input = {}) {
  const t = input.target || {};
  if (!PR_COMMANDS.includes(input.command)) throw new Error(`command must be one of ${PR_COMMANDS.join(", ")}`);
  if (!W.getProject(t.customer, t.project)) throw new Error("no such project");
  const number = Number(t.pr);
  if (!Number.isInteger(number) || number <= 0 || !t.card) throw new Error("a pull request command needs a card and a pull request number");
  const messageId = input.message_id ? String(input.message_id).slice(0, 300) : null;
  if (messageId) {
    const seen = readInstructions().find((i) => i.message_id === messageId);
    if (seen) return seen;
  }
  const item = {
    id: `I-${Date.now().toString(36)}${randomBytes(2).toString("hex")}`,
    ts: new Date().toISOString(),
    source: "email",
    from: String(input.from || "unknown").slice(0, 200),
    subject: input.subject ? String(input.subject).slice(0, 200) : null,
    text: String(input.text || "").trim().slice(0, 4000),
    action: "pr",
    pr_command: input.command,
    target: { customer: t.customer, project: t.project, card: String(t.card).slice(0, 80), pr: number },
    status: "queued",
    result: null,
    message_id: messageId,
  };
  save((items) => items.push(item));
  return item;
}

const GO_AHEAD = /^\s*(ok[,.!]?\s*)?(go|went) with (your|the) suggestions?|^\s*(use|take) (your|the) suggestions?|^\s*your call\b|^\s*(sounds good|go ahead)[.!]?\s*$/i;

function cleanAnswers(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(a)) if (/^Q\d{1,2}$/.test(k) && String(v ?? "").trim()) out[k] = String(v).trim().slice(0, 2000);
  return Object.keys(out).length ? out : undefined;
}

/** The message that hands your answers back to the product owner. */
export function answersMessage(card) {
  const lines = [];
  if (card.request) lines.push("Your earlier request:", card.request, "");
  lines.push(`My answers to your questions (${card.id}${card.title ? `, ${card.title}` : ""}):`, W.questionsText(card));
  if (card.orientation) lines.push("", `Your orientation was: ${card.orientation}`);
  lines.push("", "Now write the backlog from this. Ask again only if something critical is still open.");
  return lines.join("\n");
}

/** Messages to the product owner the runner has not finished, oldest first. */
export function openPoMessages() {
  return readInstructions().filter((i) => i.action === "po" && i.status === "applied" && ["queued", "waiting"].includes(i.po?.status));
}

/** Runner side: record how a product owner message is going (thinking, waiting, done, failed). */
export function patchPo(id, patch, result) {
  return patchItem(id, (x) => {
    x.po = { ...(x.po || {}), ...patch, at: new Date().toISOString() };
    if (result) x.result = String(result).slice(0, 300);
  });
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
    let po = null;
    if (action === "po") {
      po = { status: "queued", mode: it.mode || "auto", queued_at: new Date().toISOString() };
      result = it.mode === "questions" ? "sent to the product owner, who will reply with questions for you" : "sent to the product owner";
    } else if (action === "backlog" || action === "ready") {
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
      if (W.isQuestions(card)) {
        if (action !== "answer") throw new Error(`${card.id} is a todo for you; answer it`);
        // "Go with your suggestions" (typed in the office chat or an email reply) finishes it.
        const finish = !!it.finish || (!it.answers && GO_AHEAD.test(it.text));
        const { card: c, complete } = W.answerQuestions(target.customer, target.project, card.id, it.answers || it.text, { by: author, finish });
        const open = c.questions.filter((q) => q.answer == null).length;
        if (complete) {
          const next = submitInstruction({
            text: answersMessage(c), action: "po", mode: "plan", source: it.source, from: it.from,
            target: { customer: target.customer, project: target.project, card: c.id },
          }, { by, apply: true });
          result = `answers on ${c.id} went back to the product owner (${next.id})`;
        } else {
          result = `${c.questions.length - open} of ${c.questions.length} answered on ${c.id}; ${open} still open`;
        }
        return patchItem(id, (x) => {
          Object.assign(x, { status: "applied", action, target, result, applied_at: new Date().toISOString(), applied_by: author, delivery: null });
        });
      }
      const label = action === "answer" ? "Answer" : "Steer";
      W.addCardNote(target.customer, target.project, card.id, `${label}${it.source === "email" ? ` (email from ${it.from})` : ""}: ${it.text}`, { by: author });
      const runId = card.active_run_id || null;
      if (runId) delivery = { run_id: runId, type: action === "answer" ? "info" : "steer", resume: action === "answer", status: "pending" };
      else if (action === "steer") throw new Error(`${card.id} has no running run to steer`);
      result = runId ? `noted on ${card.id}; goes to run ${runId} on the dispatcher's next tick` : `noted on ${card.id} (no run is attached)`;
    }
    return patchItem(id, (x) => {
      Object.assign(x, { status: "applied", action, target, result, applied_at: new Date().toISOString(), applied_by: author, delivery, ...(po ? { po } : {}) });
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

/** Update one instruction in place (the runner records a command's outcome this way). */
export function patchInstruction(id, fn) {
  return patchItem(id, fn);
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
    else if (cmd === "add" && pos.length >= 2) out(submitInstruction({ text: flags.text, action: flags.action || "backlog", mode: flags.mode, finish: flags.finish, source: "cli", from: "cli", target: { customer: pos[0], project: pos[1], card: flags.card } }, { by: "user" }));
    else if (cmd === "accept" && pos[0]) out(applyInstruction(pos[0], { by: "user", override: { customer: flags.customer, project: flags.project, action: flags.action, card: flags.card } }));
    else if (cmd === "reject" && pos[0]) out(rejectInstruction(pos[0], { by: "user", reason: flags.reason }));
    else {
      process.stderr.write('usage: node _instruct.mjs list | add <customer> <project> --text "..." [--action backlog|ready|answer|steer|po --mode auto|questions|plan --card ID --finish] | accept <id> [--customer c --project p --action a] | reject <id>\n');
      process.exit(1);
    }
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
