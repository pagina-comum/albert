// Agent audit: one agent's definition, skills, where it worked, what it was asked and what it
// asked of others, rebuilt from the run store. Prompt text from transcripts is never part of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { RUNTIME, sandbox } from "./_helpers.mjs";

const A = await import(new URL("_audit.mjs", RUNTIME).href);

const DEF = `---
name: loop-worker
description: Builds one task.
model: sonnet
tools: [Read, Edit, Bash]
skills:
  - house-style
color: teal
---
You are the worker. Build exactly the task you are given.
`;

function fixture(sb) {
  const h = join(sb.base, "harness");
  for (const d of ["agents", "skills/house-style", "skills/albert", "workflows"]) mkdirSync(join(h, d), { recursive: true });
  writeFileSync(join(h, "agents", "loop-worker.md"), DEF);
  writeFileSync(join(h, "agents", "loop-verifier.md"), "---\nname: loop-verifier\n---\nCheck it.\n");
  writeFileSync(join(h, "skills", "house-style", "SKILL.md"), "---\nname: house-style\ndescription: Our conventions.\n---\nUse tabs.\n");
  writeFileSync(join(h, "skills", "albert", "SKILL.md"), "---\nname: albert\ndescription: The orchestrator.\n---\nRun the loop.\n");
  writeFileSync(join(h, "workflows", "chunk-exec.js"), "// executor\n");

  const run = (id, card, events, tasks) => {
    const dir = join(sb.ALBERT_STORE_ROOT, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(join(dir, "tasks.json"), JSON.stringify({ tasks }));
    writeFileSync(join(dir, "progress.json"), JSON.stringify({ status: "done" }));
    if (card) writeFileSync(join(dir, "card.json"), JSON.stringify(card));
  };
  const t = (m) => `2026-12-10T10:${String(m).padStart(2, "0")}:00.000Z`;
  run("run-a", { customer: "acme", project: "store", card: { id: "c1", title: "Cart API", initiator: "human" } }, [
    { ts: t(0), type: "wake.start", actor: "controller", span_id: "w1", phase: "start", trace_id: "T" },
    { ts: t(1), type: "chunk.start", actor: "albert", span_id: "k1", parent_id: "w1", phase: "start", trace_id: "T" },
    { ts: t(2), type: "task.dispatched", actor: "albert", target: "loop-worker", task_id: "T1", summary: "send T1" },
    { ts: t(3), type: "task.start", actor: "loop-worker", span_id: "s1", parent_id: "k1", phase: "start", task_id: "T1", trace_id: "T" },
    { ts: t(4), type: "verify.start", actor: "loop-verifier", span_id: "s2", parent_id: "s1", phase: "start", task_id: "T1", trace_id: "T" },
    { ts: t(5), type: "verify.end", actor: "loop-verifier", span_id: "s2", phase: "end", span_status: "ok", duration_ms: 60000 },
    { ts: t(6), type: "thought", actor: "loop-worker", summary: "adding the cart route" },
    { ts: t(6), type: "tool.used", actor: "loop-worker", tool: "Edit" },
    { ts: t(7), type: "task.end", actor: "loop-worker", span_id: "s1", phase: "end", span_status: "ok", duration_ms: 240000 },
    { ts: t(8), type: "verdict", actor: "loop-worker", target: "albert", summary: "PASS T1 cart route added" },
  ], [{ id: "T1", title: "Cart API", description: "Add POST /cart", role: "loop-worker", model: "sonnet", verify: { commands: ["npm test"], gates: ["review"] } }]);
  run("run-b", { customer: "globex", project: "site", card: { id: "c9", title: "Footer" } }, [
    { ts: t(20), type: "task.start", actor: "loop-worker", span_id: "x1", phase: "start", task_id: "T9" },
    { ts: t(21), type: "task.end", actor: "loop-worker", span_id: "x1", phase: "end", span_status: "fail", duration_ms: 1000 },
  ], [{ id: "T9", title: "Footer" }]);
  return { agentsDir: join(h, "agents"), skillsDir: join(h, "skills"), workflowsDir: join(h, "workflows"), owner: () => null, now: Date.parse(t(30)) };
}

test("the definition carries its system prompt, tools, model, skills and file hash", () => {
  const sb = sandbox();
  try {
    const o = fixture(sb);
    const a = A.auditAgent("loop-worker", o);
    assert.equal(a.definition.found, true);
    assert.equal(a.definition.model, "sonnet");
    assert.deepEqual(a.definition.tools, ["Read", "Edit", "Bash"]);
    assert.deepEqual(a.definition.skills_declared, ["house-style"]);
    assert.equal(a.definition.other.color, "teal");
    assert.match(a.definition.system_prompt, /You are the worker/);
    assert.equal(a.definition.sha256, createHash("sha256").update(DEF).digest("hex"));
    assert.equal(a.skills.length, 1);
    assert.equal(a.skills[0].found, true);
    assert.equal(a.skills[0].description, "Our conventions.");
    assert.ok(a.executor && a.executor.sha256, "executor template is hashed");
  } finally { sb.restore(); }
});

test("requests in and out, who asked, outcomes, customers and projects", () => {
  const sb = sandbox();
  try {
    const o = fixture(sb);
    const a = A.auditAgent("loop-worker", o);
    assert.equal(a.requests_in.length, 2, "the dispatch and its span count once, plus run-b");
    const t1 = a.requests_in.find((r) => r.run_id === "run-a");
    assert.equal(t1.from, "albert", "the orchestrator's chunk asked for it");
    assert.equal(t1.task.description, "Add POST /cart");
    assert.deepEqual(t1.task.verify_commands, ["npm test"]);
    assert.equal(t1.duration_ms, 240000);
    assert.equal(a.outcomes.ok, 1);
    assert.equal(a.outcomes.fail, 1);
    assert.equal(a.requests_out.length, 1);
    assert.equal(a.requests_out[0].to, "loop-verifier");
    assert.equal(a.reports.length, 1);
    assert.equal(a.outcomes.pass_reports, 1);
    assert.equal(a.narration.length, 1);
    assert.equal(a.tools.Edit, 1);
    assert.deepEqual(a.where.customers.map((c) => c.customer), ["acme", "globex"]);
    assert.equal(a.totals.runs, 2);
    assert.equal(a.totals.projects, 2);
  } finally { sb.restore(); }
});

test("filters narrow by customer and run; the verifier sees who asked it", () => {
  const sb = sandbox();
  try {
    const o = fixture(sb);
    assert.equal(A.auditAgent("loop-worker", { ...o, customer: "globex" }).requests_in.length, 1);
    assert.equal(A.auditAgent("loop-worker", { ...o, run: "run-a" }).totals.runs, 1);
    const v = A.auditAgent("loop-verifier", o);
    assert.equal(v.requests_in.length, 1);
    assert.equal(v.requests_in[0].from, "loop-worker");
  } finally { sb.restore(); }
});

test("the orchestrator is audited under its aliases, without its own steps as requests", () => {
  const sb = sandbox();
  try {
    const o = fixture(sb);
    const a = A.auditAgent("controller", o);
    assert.equal(a.agent, "albert");
    assert.equal(a.definition.kind, "orchestrator");
    assert.deepEqual(a.skills.map((s) => s.name), ["albert"]);
    assert.equal(a.requests_in.length, 1, "the wake from the dispatcher; its chunk is its own step");
    assert.equal(a.requests_in[0].from, "dispatcher");
    assert.ok(a.requests_out.some((r) => r.to === "loop-worker"));
  } finally { sb.restore(); }
});

test("markdown report and name validation", () => {
  const sb = sandbox();
  try {
    const o = fixture(sb);
    const md = A.toMarkdown(A.auditAgent("loop-worker", o));
    assert.match(md, /loop-worker/);
    assert.match(md, /You are the worker/);
    assert.match(md, /Add POST \/cart/);
    assert.throws(() => A.auditAgent("../etc", o), /invalid agent name/);
    assert.equal(A.auditAgent("nobody", o).definition.found, false);
  } finally { sb.restore(); }
});
