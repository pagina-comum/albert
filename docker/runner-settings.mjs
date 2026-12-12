#!/usr/bin/env node
// runner-settings.mjs - merge the runner container's permission policy into settings.json.
//
//   node runner-settings.mjs <settings.json>
//
// Headless `claude -p` cannot answer a permission prompt, so anything not allowed here is
// simply denied mid-run. The allowlist is therefore the runner's real capability set: the
// toolchains a project build needs, git, gh, and the Albert runtime. The container is the
// outer boundary (no host home, no Docker socket, projects mounted read-write on purpose);
// the deny list keeps the agent away from the credentials that boundary still holds.
// Idempotent: entries it owns are replaced, entries the user added are kept.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const RUNNER_ALLOW = [
  "Read", "Edit", "Write", "Glob", "Grep", "Agent", "Workflow", "Skill", "TodoWrite",
  "WebFetch", "WebSearch",
  "Bash(git:*)", "Bash(gh:*)", "Bash(node:*)", "Bash(npm:*)", "Bash(npx:*)", "Bash(pnpm:*)",
  "Bash(yarn:*)", "Bash(python3:*)", "Bash(python:*)", "Bash(pip:*)", "Bash(pytest:*)",
  "Bash(bash:*)", "Bash(sh:*)", "Bash(make:*)", "Bash(rg:*)", "Bash(jq:*)", "Bash(ls:*)",
  "Bash(cat:*)", "Bash(mkdir:*)", "Bash(cp:*)", "Bash(mv:*)", "Bash(rm:*)", "Bash(test:*)",
  "Bash(find:*)", "Bash(sed:*)", "Bash(head:*)", "Bash(tail:*)", "Bash(wc:*)", "Bash(diff:*)",
];

export const RUNNER_DENY = [
  // The credential copy and any env file the user mounted by accident.
  "Read(~/.claude/.credentials.json)", "Read(/host-claude/**)", "Read(**/.env)", "Read(**/.env.*)",
  "Bash(cat ~/.claude/.credentials.json:*)",
  // Rewriting shared history is never a runner decision; the skill's merge policy says so too.
  "Bash(git push --force:*)", "Bash(git push -f:*)", "Bash(git push --force-with-lease:*)",
  "Bash(gh repo delete:*)", "Bash(gh release delete:*)",
];

const TAG = "albert-runner";

export function mergeRunnerSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const p = s.permissions && typeof s.permissions === "object" ? s.permissions : {};
  const owned = new Set(Array.isArray(s[`_${TAG}_owned`]) ? s[`_${TAG}_owned`] : []);
  const keep = (list) => (Array.isArray(list) ? list.filter((x) => !owned.has(x)) : []);
  p.allow = [...new Set([...keep(p.allow), ...RUNNER_ALLOW])];
  p.deny = [...new Set([...keep(p.deny), ...RUNNER_DENY])];
  // acceptEdits, never bypassPermissions: the deny list above only binds when it is honoured.
  p.defaultMode = "acceptEdits";
  s.permissions = p;
  s[`_${TAG}_owned`] = [...RUNNER_ALLOW, ...RUNNER_DENY];
  return s;
}

if (process.argv[1] && process.argv[1].endsWith("runner-settings.mjs")) {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write("usage: node runner-settings.mjs <settings.json>\n");
    process.exit(1);
  }
  const cur = existsSync(file) ? JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "") || "{}") : {};
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(mergeRunnerSettings(cur), null, 2) + "\n");
  process.stdout.write(`runner permissions merged into ${file}\n`);
}
