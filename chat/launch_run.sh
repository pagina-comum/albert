#!/usr/bin/env bash
# Launch a detached /albert run on Linux or macOS: the twin of launch_run.ps1.
#
#   launch_run.sh <project-dir> <prompt>
#
# Interactive Claude Code needs a terminal, and /loop keeps it alive between wakes, so the run
# gets its own tmux session that survives the chat app exiting. Attach with
#   tmux attach -t albert-<n>
# Without tmux there is no safe detached terminal; use ALBERT_DISPATCH_MODE=cards and a
# dispatcher instead.
set -euo pipefail
project="${1:?project dir}"
prompt="${2:?prompt}"
[ -d "$project" ] || { echo "project directory not found: $project" >&2; exit 1; }
command -v claude >/dev/null || { echo "claude CLI not found on PATH" >&2; exit 1; }
command -v tmux >/dev/null || { echo "tmux is not installed; set ALBERT_DISPATCH_MODE=cards and run a dispatcher" >&2; exit 1; }
name="albert-$(date +%s)"
# The prompt is passed as its own argv entry to tmux, never through a shell string.
tmux new-session -d -s "$name" -c "$project" claude "$prompt"
echo "$name"
