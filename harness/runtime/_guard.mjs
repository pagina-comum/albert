// Delivery guard for dispatcher runs: the project's "all code goes through a pull request"
// rule enforced, not just asked for. Two layers, both scoped to the one claude process:
//
// 1. A git pre-push hook that refuses any push to a protected branch. It is installed by
//    pointing core.hooksPath at a per-run folder through GIT_CONFIG_* environment variables,
//    so nothing in the project's repository changes. Every other hook in that folder just
//    runs the project's own hook of the same name, so husky and friends keep working.
// 2. Claude Code's --disallowedTools for the obvious commands (a push to a protected branch,
//    and `gh pr merge` when people merge), so the agent learns early instead of at push time.
//
// A merge done on GitHub's side (an API call) cannot be stopped from here: turn on branch
// protection for the base branch on GitHub as well. docs/workspace.md says so.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

// Client-side hooks git may run while an agent works; each forwards to the project's own.
export const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit",
  "prepare-commit-msg", "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge",
  "post-rewrite", "pre-auto-gc", "reference-transaction", "push-to-checkout", "post-index-change",
];

const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** What to guard for one run, from the project's effective goals and the run's merge policy. */
export function guardFor(goals, policy = {}) {
  const d = goals?.delivery || {};
  const protectedBranches = d.require_pr === false ? [] : (d.protected_branches || []).filter((b) => BRANCH_RE.test(b) && !b.startsWith("-"));
  return { protected: protectedBranches, denyMerge: policy.merge_policy !== "auto_on_signoff" && d.merge === "human" };
}

export const isActive = (g) => !!g && (g.protected.length > 0 || g.denyMerge);

/** Claude Code permission rules that refuse the commands the guard is about. */
export function disallowedTools(g) {
  const out = [];
  for (const b of g?.protected || []) out.push(`Bash(git push origin ${b}:*)`, `Bash(git push origin HEAD:${b}:*)`, `Bash(git push -f origin ${b}:*)`, `Bash(git push --force origin ${b}:*)`);
  if (g?.denyMerge) out.push("Bash(gh pr merge:*)");
  return out;
}

/** The project's own hooks folder: core.hooksPath if set, else .git/hooks. */
export function originalHooksDir(cwd) {
  const git = (...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim();
  try {
    const top = git("rev-parse", "--show-toplevel");
    let configured = "";
    try { configured = git("config", "--get", "core.hooksPath"); } catch { /* not set */ }
    if (configured) return isAbsolute(configured) ? configured : resolve(top, configured);
    const common = git("rev-parse", "--git-common-dir");
    return join(isAbsolute(common) ? common : resolve(cwd, common), "hooks");
  } catch {
    return null;
  }
}

export function prePushScript(g, origDir) {
  const cases = g.protected.map((b) => `refs/heads/${b}`).join("|");
  const orig = origDir ? sq(join(origDir, "pre-push").replace(/\\/g, "/")) : "''";
  return `#!/bin/sh
# Amalia delivery guard: this project's work reaches ${g.protected.join(", ")} only through a pull request.
input=$(cat)
blocked=""
while read -r lref lsha rref rsha; do
  case "$rref" in
    ${cases || "__none__"}) blocked="$blocked \${rref#refs/heads/}" ;;
  esac
done <<AMALIA_EOF
$input
AMALIA_EOF
if [ -n "$blocked" ]; then
  echo "Amalia guard: pushing to protected branch(es)$blocked is not allowed in this project." >&2
  echo "Push your own branch and open a pull request against it instead." >&2
  exit 1
fi
orig=${orig}
if [ -n "$orig" ] && [ -x "$orig" ]; then
  printf '%s\\n' "$input" | "$orig" "$@"
  exit $?
fi
exit 0
`;
}

export function forwardScript(name, origDir) {
  const orig = origDir ? sq(join(origDir, name).replace(/\\/g, "/")) : "''";
  return `#!/bin/sh
# Amalia delivery guard: runs the project's own ${name} hook, if it has one.
orig=${orig}
if [ -n "$orig" ] && [ -x "$orig" ]; then exec "$orig" "$@"; fi
exit 0
`;
}

/**
 * Write the run's hooks folder and return what the claude process needs: environment
 * variables that point git at it, and --disallowedTools rules. Null when nothing is guarded.
 */
export function prepareGuard(dir, cwd, g, env = process.env) {
  if (!isActive(g)) return null;
  const hooks = join(dir, "guard-hooks");
  mkdirSync(hooks, { recursive: true });
  const origDir = cwd ? originalHooksDir(cwd) : null;
  const write = (name, text) => {
    const f = join(hooks, name);
    writeFileSync(f, text);
    chmodSync(f, 0o755);
  };
  write("pre-push", prePushScript(g, origDir));
  for (const h of HOOKS) write(h, forwardScript(h, origDir));
  // GIT_CONFIG_COUNT adds to any config the environment already passes this way
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return {
    hooks,
    original_hooks: origDir,
    env: { GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: "core.hooksPath", [`GIT_CONFIG_VALUE_${n}`]: hooks.replace(/\\/g, "/") },
    disallowed: disallowedTools(g),
  };
}
