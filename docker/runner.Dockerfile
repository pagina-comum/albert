# Albert runner: the dispatcher plus headless Claude Code, working on bind-mounted projects.
#
#   docker compose up -d runner
#
# Build args:
#   CLAUDE_CODE_VERSION  npm version or dist-tag of @anthropic-ai/claude-code (default latest)
#   WITH_BROWSER         1 installs Playwright Chromium for the qa and designer critics (+~600 MB)
FROM node:22-bookworm

ARG CLAUDE_CODE_VERSION=latest
ARG WITH_BROWSER=0

# Toolchain a typical project build and the harness need. gh comes from GitHub's own apt repo
# because Debian's package lags far behind the API the harness calls.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git jq ripgrep python3 python3-pip python3-venv make less procps tini; \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends gh; \
    rm -rf /var/lib/apt/lists/*

RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" && npm cache clean --force

# The node image ships user `node` with uid 1000, which matches the first user on most Linux
# hosts, so files the runner writes into bind-mounted projects stay owned by you. Renamed so
# logs and paths read as Albert's.
RUN usermod -l albert -d /home/albert -m node && groupmod -n albert node

# Outside /home/albert on purpose: the home directory is a volume, and a volume keeps the
# browser of the first image forever while rebuilt images bring newer ones.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN if [ "$WITH_BROWSER" = "1" ]; then \
      npx -y playwright@latest install --with-deps chromium && chmod -R a+rX /opt/ms-playwright; \
    fi

COPY --chown=albert:albert . /opt/albert
RUN sed -i 's/\r$//' /opt/albert/install.sh /opt/albert/docker/*.sh \
 && chmod +x /opt/albert/install.sh /opt/albert/docker/runner-entrypoint.sh \
 && printf '#!/bin/sh\nexec node /data/agent-runs/_cli.mjs "$@"\n' > /usr/local/bin/albert \
 && chmod 755 /usr/local/bin/albert

# The run store and workspace live outside ~/.claude: Claude Code treats every .claude folder
# as a protected path and refuses the Write tool there in unattended modes, and runs must
# write progress.json and friends. The mount points are created as albert, so the named
# volumes initialise with albert's ownership.
RUN mkdir -p /data/agent-runs /data/workspace && chown -R albert:albert /data

USER albert
WORKDIR /home/albert
RUN mkdir -p /home/albert/.claude/projects

ENV ALBERT_PROJECTS_DIR=/projects \
    ALBERT_STORE_ROOT=/data/agent-runs \
    ALBERT_WORKSPACE_ROOT=/data/workspace \
    ALBERT_HOOK_HOST=0.0.0.0 \
    ALBERT_HOOK_PORT=4402 \
    DISABLE_AUTOUPDATER=1

EXPOSE 4402
HEALTHCHECK --interval=60s --timeout=10s --start-period=90s --retries=3 \
  CMD node -e "const s=require(process.env.ALBERT_STORE_ROOT+'/_dispatcher.json');process.exit(Date.now()-Date.parse(s.updated_at)<240000?0:1)"

ENTRYPOINT ["/usr/bin/tini", "--", "/opt/albert/docker/runner-entrypoint.sh"]
