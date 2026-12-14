#!/usr/bin/env bash
# install.sh - install the Albert harness on Linux or macOS (and inside the Docker runner).
# The Linux twin of install.ps1: same files, same template tokens, forward-slash paths.
#
#   ./install.sh [--claude-dir DIR] [--projects-dir DIR] [--store-dir DIR] [--with-hooks]
#
# --store-dir puts the run store (runtime modules, runs, dispatcher state) somewhere other
# than <claude-dir>/agent-runs. Claude Code treats every .claude folder as a protected path
# and refuses the Write tool there in unattended modes, so the Docker runner keeps its store
# in /data/agent-runs.
#
# It copies the /albert skill, the agent roster, the chunk-exec workflow and the runtime
# modules into your Claude Code config. It does not register a background service: on Linux
# and macOS run the console with `node console/server.mjs`, or use docker compose.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
claude_dir="${HOME}/.claude"
projects_dir="$(dirname "$repo")"
store_dir=""
with_hooks=0

while [ $# -gt 0 ]; do
  case "$1" in
    --claude-dir) claude_dir="$2"; shift 2 ;;
    --projects-dir) projects_dir="$2"; shift 2 ;;
    --store-dir) store_dir="$2"; shift 2 ;;
    --with-hooks) with_hooks=1; shift ;;
    -h|--help) sed -n 2,10p "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

[ -n "$store_dir" ] || store_dir="$claude_dir/agent-runs"

command -v node >/dev/null || { echo "Node.js is not on PATH. Install Node 20+ and re-run." >&2; exit 1; }

# Resolve the template tokens with Node, not sed: paths may contain characters sed treats as
# syntax, and Node keeps this identical to the PowerShell installer's behaviour.
install_file() {
  local src="$1" dst="$2"
  mkdir -p "$(dirname "$dst")"
  CLAUDE_DIR="$claude_dir" PROJECTS_DIR="$projects_dir" CONSOLE_DIR="$repo/console" STORE_DIR="$store_dir" \
    node -e 'const fs=require("fs");const [s,d]=process.argv.slice(1);let t=fs.readFileSync(s,"utf8");
// The store token first: {{CLAUDE_DIR}}/agent-runs names the store wherever it lives.
t=t.split("{{CLAUDE_DIR}}/agent-runs").join(process.env.STORE_DIR);
t=t.split("{{STORE_DIR}}").join(process.env.STORE_DIR);
for (const k of ["CLAUDE_DIR","PROJECTS_DIR","CONSOLE_DIR"]) t=t.split("{{"+k+"}}").join(process.env[k]);
fs.writeFileSync(d,t);' "$src" "$dst"
}

echo "Installing Albert"
echo "  claude dir   : $claude_dir"
echo "  projects dir : $projects_dir"
echo "  run store    : $store_dir"

install_file "$repo/harness/skills/albert/SKILL.md" "$claude_dir/skills/albert/SKILL.md"
echo "  [ok] skill: /albert"

generic="code-reviewer security-reviewer performance-reviewer doc-writer refactor-worker codebase-locator"
for f in "$repo"/harness/agents/*.md; do
  name="$(basename "$f" .md)"
  dst="$claude_dir/agents/$name.md"
  if [[ " $generic " == *" $name "* ]] && [ -e "$dst" ]; then
    echo "  kept your existing helper agent: $name"
    continue
  fi
  install_file "$f" "$dst"
done
echo "  [ok] agents"

install_file "$repo/harness/workflows/chunk-exec.js" "$claude_dir/workflows/chunk-exec.js"
echo "  [ok] workflow: chunk-exec"

for f in "$repo"/harness/runtime/_*.mjs; do
  install_file "$f" "$store_dir/$(basename "$f")"
done
install_file "$repo/harness/runtime/agent-runs-README.md" "$store_dir/README.md"
echo "  [ok] run store runtime (existing run data left untouched)"

if [ "$with_hooks" = 1 ]; then
  node "$repo/tools/install-hooks.mjs" add "$claude_dir/settings.json" "$store_dir/_hook.mjs"
fi

echo
echo "Installed. Run a goal:   /albert \"<your goal>\""
echo "Console:                 node $repo/console/server.mjs   (http://localhost:4400)"
echo "Board and dispatcher:    see docs/docker.md"
