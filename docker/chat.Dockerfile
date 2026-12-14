# Albert chat: the Chainlit concierge, in cards mode (it puts work on the board; the runner
# launches it). Optional: `docker compose --profile chat up -d`.
FROM node:22-bookworm-slim AS node

FROM python:3.12-slim-bookworm
ARG CLAUDE_CODE_VERSION=latest
# Node runs the runtime modules (_inbox, _workspace, _dispatch) the chat tools shell out to,
# and the Claude Code CLI the Agent SDK drives.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force \
 && apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 albert
COPY --chown=albert:albert chat/requirements.txt /app/chat/requirements.txt
RUN pip install --no-cache-dir -r /app/chat/requirements.txt
COPY --chown=albert:albert chat /app/chat
COPY --chown=albert:albert harness/runtime /app/harness/runtime
# The product owner and project manager take their prompts from their roster files.
COPY --chown=albert:albert harness/agents /app/harness/agents
COPY --chown=albert:albert docker/chat-entrypoint.sh /app/docker/chat-entrypoint.sh
RUN sed -i 's/\r$//' /app/docker/chat-entrypoint.sh && chmod +x /app/docker/chat-entrypoint.sh

USER albert
WORKDIR /app/chat
ENV ALBERT_STORE_ROOT=/data/agent-runs \
    ALBERT_WORKSPACE_ROOT=/data/workspace \
    ALBERT_PROJECTS_DIR=/projects \
    ALBERT_INBOX_MJS=/app/harness/runtime/_inbox.mjs \
    ALBERT_DISPATCH_MODE=cards \
    ALBERT_CHAT_PORT=4401 \
    DISABLE_AUTOUPDATER=1
EXPOSE 4401
ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker/chat-entrypoint.sh"]
CMD ["python", "-m", "uvicorn", "server:app", "--host", "0.0.0.0", "--port", "4401"]
