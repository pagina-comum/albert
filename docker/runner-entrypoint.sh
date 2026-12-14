#!/usr/bin/env bash
# runner-entrypoint.sh - prepare the Albert runner container, then hand over to the dispatcher.
#
# Credentials, in order of preference:
#   1. CLAUDE_CODE_OAUTH_TOKEN  a long-lived token from `claude setup-token` (works on every
#                               host OS, and the only option on macOS where the login lives in
#                               the Keychain, not in a file)
#   2. /host-claude/.credentials.json  your host's Claude Code login, mounted read-only
#   3. ANTHROPIC_API_KEY        pay-as-you-go API billing
# With none of them the dispatcher still runs (board, schedules, webhooks) but launches nothing.
set -euo pipefail

CLAUDE_DIR="${HOME}/.claude"
mkdir -p "$CLAUDE_DIR"

auth="none"
if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then
  auth="oauth-token"
elif [ -f /host-claude/.credentials.json ]; then
  # Copied, not used in place: the mount stays read-only so nothing in the container can
  # corrupt the host login, and the copy is private to this user. Re-copied only when the
  # host file is newer, so a token the CLI refreshed in here is not clobbered on restart.
  if [ ! -f "$CLAUDE_DIR/.credentials.json" ] || [ /host-claude/.credentials.json -nt "$CLAUDE_DIR/.credentials.json" ]; then
    install -m 600 /host-claude/.credentials.json "$CLAUDE_DIR/.credentials.json"
  fi
  auth="host-login"
elif [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  auth="api-key"
fi
echo "albert-runner: auth = $auth"

# Skip the first-run onboarding screen headless mode would otherwise trip over.
if [ ! -f "${HOME}/.claude.json" ]; then
  echo '{"hasCompletedOnboarding": true}' > "${HOME}/.claude.json"
fi

STORE_ROOT="${ALBERT_STORE_ROOT:-/data/agent-runs}"
/opt/albert/install.sh --claude-dir "$CLAUDE_DIR" --projects-dir "${ALBERT_PROJECTS_DIR:-/projects}" --store-dir "$STORE_ROOT" --with-hooks
node /opt/albert/docker/runner-settings.mjs "$CLAUDE_DIR/settings.json"

# Bind-mounted repositories are owned by the host user; git refuses them without this.
git config --global --get-all safe.directory | grep -qx '\*' || git config --global --add safe.directory '*'
git config --global user.name >/dev/null || git config --global user.name "${ALBERT_GIT_NAME:-Albert Runner}"
git config --global user.email >/dev/null || git config --global user.email "${ALBERT_GIT_EMAIL:-albert-runner@localhost}"
# Windows checkouts mounted into Linux: keep the host's line endings, do not rewrite them.
git config --global core.autocrlf input

if [ "$auth" = "none" ]; then
  export ALBERT_DISPATCH_PAUSED=1
  export ALBERT_DISPATCH_PAUSED_REASON="No Claude credentials in the runner. Set CLAUDE_CODE_OAUTH_TOKEN or mount your ~/.claude, then restart the runner."
  echo "albert-runner: no credentials, dispatcher will not launch runs" >&2
fi

if [ $# -gt 0 ]; then
  exec "$@"
fi
exec node "$STORE_ROOT/_dispatch.mjs" run
