// chunk-exec.js runs inside the Workflow tool (top-level await and return, injected globals),
// so it cannot be imported. The pure helpers sit between @pure-begin and @pure-end and are
// evaluated here on their own; the whole script is syntax-checked inside an async wrapper, and
// a stubbed agent() drives it end to end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../harness/workflows/chunk-exec.js", import.meta.url), "utf8");
const pure = SRC.slice(SRC.indexOf("// @pure-begin"), SRC.indexOf("// @pure-end"));
const H = new Function(`${pure}; return { normalizeRole, resolveGates, tierLadder, isLimitText, spanId, topoOrder, isDesign };`)();

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const body = SRC.replace("export const meta", "const meta").replaceAll("{{CLAUDE_DIR}}", "/home/u/.claude");
const script = new AsyncFunction("agent", "phase", "log", "parallel", "args", body);

test("normalizeRole tolerates agent names and aliases", () => {
  assert.equal(H.normalizeRole("loop-designer"), "designer");
  assert.equal(H.normalizeRole(" UX "), "designer");
  assert.equal(H.normalizeRole("data_science"), "data-scientist");
  assert.equal(H.normalizeRole("infra"), "devops");
});

test("resolveGates maps reviewers, keeps assertions as criteria, adds extra and design gates", () => {
  const g = H.resolveGates({ gates: ["security", "no-em-en-dashes"], role: "designer" }, ["code-reviewer", "SECURITY"]);
  assert.deepEqual(g.map((x) => x.agentType), ["security-reviewer", "code-reviewer", "code-reviewer", "loop-designer"]);
  assert.equal(g[1].criterion, "no-em-en-dashes");
});

test("tierLadder respects the model cap", () => {
  assert.deepEqual(H.tierLadder("haiku", "opus"), ["haiku", "sonnet"]);
  assert.deepEqual(H.tierLadder("sonnet", "sonnet"), ["sonnet"]);
  assert.deepEqual(H.tierLadder("opus", "haiku"), ["haiku"]);
  assert.deepEqual(H.tierLadder(undefined, "opus"), ["sonnet", "opus"]);
});

test("limit text detection is specific", () => {
  assert.ok(H.isLimitText("Claude usage limit reached. Your limit will reset at 7pm"));
  assert.ok(!H.isLimitText("add rate limiting to /login"));
});

test("spanId is deterministic and store-safe", () => {
  assert.equal(H.spanId("p", "C1", "T 1", "sonnet"), "p.C1.T_1.sonnet");
  assert.match(H.spanId("g", "C1", "T1", "a/b c"), /^[A-Za-z0-9._-]+$/);
});

test("topoOrder orders dependencies first and survives a cycle", () => {
  assert.deepEqual(H.topoOrder([{ id: "b", depends_on: ["a"] }, { id: "a" }]), ["a", "b"]);
  assert.equal(H.topoOrder([{ id: "a", depends_on: ["b"] }, { id: "b", depends_on: ["a"] }]).length, 2);
});

function harness(overrides = {}) {
  const calls = [];
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts });
    const o = overrides[opts.label.split(":")[0]];
    if (typeof o === "function") return o(prompt, opts);
    if (o !== undefined) return o;
    switch (opts.label.split(":")[0]) {
      case "load":
        return { git_root: "/p", chunk_branch: "harness/r-c1", base_branch: "main", model_cap: "sonnet", extra_gates: ["security"], tasks: [{ id: "T1", role: "worker", model: "sonnet", description: "d" }, { id: "T2", role: "designer", model: "haiku", description: "e", depends_on: ["T1"] }] };
      case "worktrees":
        return { worktrees: [{ task_id: "T1", path: "/w/1", branch: "b1" }, { task_id: "T2", path: "/w/2", branch: "b2" }] };
      case "merge":
        return { merged: ["b1", "b2"], conflicts: [] };
      default:
        return { passed: true, pass: true };
    }
  };
  const parallel = (fns) => Promise.all(fns.map((f) => f()));
  return { calls, run: () => script(agent, () => {}, () => {}, parallel, { run_id: "r", chunk: "c1", parent_span: "s-ctl" }) };
}

test("end to end: both tasks pass, merge in order, spans carry the parent", async () => {
  const h = harness();
  const out = await h.run();
  assert.equal(out.results.filter((r) => r.passed).length, 2);
  assert.equal(out.rate_limited, false);
  const produce = h.calls.find((c) => c.opts.label === "produce:T1@sonnet");
  assert.match(produce.prompt, /span start r producer\.run loop-worker T1 .* --span p\.c1\.T1\.sonnet .* --parent s-ctl/);
  assert.ok(h.calls.some((c) => c.opts.label === "gate:T1:security"), "extra gate from roles applied");
  assert.ok(!h.calls.some((c) => /@opus/.test(c.opts.label)), "never escalates past the cap");
});

test("a usage limit defers the remaining tasks instead of failing them", async () => {
  const h = harness({
    produce: (prompt, opts) => {
      if (opts.label.startsWith("produce:T1")) throw new Error("Claude usage limit reached. Your limit will reset at 7pm");
      return { passed: true };
    },
  });
  const out = await h.run();
  assert.equal(out.rate_limited, true);
  assert.match(out.limit_text, /usage limit/);
  assert.ok(out.results.every((r) => r.deferred && !r.passed));
  assert.ok(!h.calls.some((c) => c.opts.label === "cleanup"));
});

test("a role outside allowed_roles is blocked, not run", async () => {
  const h = harness({
    load: { git_root: "/p", chunk_branch: "x", base_branch: "main", allowed_roles: ["worker"], tasks: [{ id: "T9", role: "devops", model: "sonnet", description: "deploy" }] },
    worktrees: { worktrees: [{ task_id: "T9", path: "/w/9", branch: "b9" }] },
  });
  const out = await h.run();
  assert.match(out.results[0].blocker, /not allowed/);
  assert.ok(!h.calls.some((c) => c.opts.label.startsWith("produce")));
});
