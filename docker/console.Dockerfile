# Albert console: the read-only web console, Kanban board, trace view and the Godot world.
#
#   docker compose up -d console      then open http://127.0.0.1:4400
#
# Build args:
#   WITH_WORLD     true builds the Godot 4 web export into the image (default); false skips it
#   GODOT_VERSION  Godot release used for the export (must match world/project.godot features)

ARG WITH_WORLD=true
ARG GODOT_VERSION=4.8-stable

# --- stage: Godot web export --------------------------------------------------------------
FROM debian:bookworm-slim AS world
ARG WITH_WORLD
ARG GODOT_VERSION
RUN set -eux; mkdir -p /out; \
    if [ "$WITH_WORLD" = "true" ]; then \
      apt-get update; \
      apt-get install -y --no-install-recommends ca-certificates curl unzip python3 libfontconfig1 libgl1; \
      rm -rf /var/lib/apt/lists/*; \
    fi
COPY world /src/world
COPY tools/fetch-godot-web-template.py /src/tools/
# Only the web template is fetched (about 10 MB) by reading the template archive with HTTP
# range requests, instead of downloading all 1.35 GB of templates for every platform.
RUN set -eux; \
    if [ "$WITH_WORLD" = "true" ]; then \
      v="${GODOT_VERSION}"; tv="$(echo "$v" | sed 's/-/./')"; \
      curl -fsSL -o /tmp/godot.zip "https://github.com/godotengine/godot/releases/download/${v}/Godot_v${v}_linux.$(uname -m | sed 's/aarch64/arm64/').zip"; \
      unzip -q /tmp/godot.zip -d /opt/godot && rm /tmp/godot.zip; \
      ln -s /opt/godot/Godot_v${v}_linux.* /usr/local/bin/godot; \
      mkdir -p "/root/.local/share/godot/export_templates/${tv}"; \
      python3 -I /src/tools/fetch-godot-web-template.py --version "$v" --out "/root/.local/share/godot/export_templates/${tv}"; \
      cd /src/world && godot --headless --import >/dev/null 2>&1 || true; \
      godot --headless --path /src/world --export-release "Web" /out/index.html; \
      test -s /out/index.wasm; \
    fi

# --- final image ----------------------------------------------------------------------------
FROM node:22-bookworm-slim
COPY --chown=node:node console /app/console
COPY --chown=node:node harness /app/harness
# Only for the demo profile, which serves generated sample data instead of your store.
COPY --chown=node:node tools/make-demo-data.mjs /app/tools/make-demo-data.mjs
COPY --from=world --chown=node:node /out /app/console/world
USER node
WORKDIR /app
ENV ALBERT_CONSOLE_POLL_MS=2000
EXPOSE 4400
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4400/api/config').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# 0.0.0.0 inside the container only; compose publishes the port on 127.0.0.1 of the host.
# The console never holds credentials, and it mounts the store read-only.
CMD ["node", "console/server.mjs", "--host", "0.0.0.0", "--port", "4400", \
     "--store", "/data/agent-runs", "--workspace", "/data/workspace", "--projects", "/data/transcripts", \
     "--agents", "/app/harness/agents", "--runtime", "/app/harness/runtime", \
     "--allow-board-writes"]
