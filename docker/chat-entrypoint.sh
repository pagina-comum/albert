#!/usr/bin/env bash
# chat-entrypoint.sh - give the concierge the same Claude login the runner uses, then start it.
# Same credential order as runner-entrypoint.sh: CLAUDE_CODE_OAUTH_TOKEN, the mounted host
# login, ANTHROPIC_API_KEY.
set -euo pipefail
mkdir -p "$HOME/.claude"
if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -f /host-claude/.credentials.json ]; then
  if [ ! -f "$HOME/.claude/.credentials.json" ] || [ /host-claude/.credentials.json -nt "$HOME/.claude/.credentials.json" ]; then
    install -m 600 /host-claude/.credentials.json "$HOME/.claude/.credentials.json"
  fi
fi
[ -f "$HOME/.claude.json" ] || echo '{"hasCompletedOnboarding": true}' > "$HOME/.claude.json"
exec "$@"
