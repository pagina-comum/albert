# Contributing

Thanks for your interest. A few ground rules keep this project simple, private, and safe.

## Hard constraints

- **Zero runtime dependencies.** The console, the runtime modules (`harness/runtime/_*.mjs`),
  and the parallel executor use only Node builtins (`node:*`). `package.json` holds scripts
  only, and there is no `npm install`. A PR that adds a dependency will be declined; find a
  builtin way or leave it out. The chat (Python) and the Godot world are separate, optional
  components with their own toolchains.
- **The privacy allowlist is sacrosanct.** `console/lib/transcript-adapter.mjs` emits only
  named, allowlisted metadata fields, never raw prompt or response text. Do not add a code
  path that reads transcript content outside that adapter, or that forwards a message body
  to the client. This is the whole reason the console is safe to run.
- **Cross-platform, Windows included.** The Windows launchers (`.cmd`, `.vbs`), the
  Scheduled Task and `install.ps1` must keep working on PowerShell 5.1. `install.sh` and the
  Docker images cover Linux and macOS. Paths written into installed files use forward slashes
  on every OS.
- **House style.** Match the terse voice of the existing agents and code. No em or en
  dashes in prose or comments; use commas, periods, or hyphens. Comments explain WHY, not
  WHAT.

## Before you open a PR

- Run `node tools/check.mjs` (syntax, the workflow parse, no em or en dashes, the privacy
  adapter rule, no dependencies, no secrets files) and `npm test` (the `node:test` suite under
  `test/`). CI runs both on Linux and Windows with Node 20 and 22.
- If you changed the chat tools, run `python -m unittest chat/test_albert_tools.py` with the
  chat's dependencies installed.
- If you changed `world/`, run the headless checks in `world/README.md`.
- If you changed anything under `docker/` or `docker-compose.yml`, run
  `docker compose --profile chat --profile otel --profile demo config -q` and build the image
  you touched.
- If you changed the console, run it (`console\restart.cmd`) and confirm the affected view
  still renders in the browser.
- If you changed an agent, the skill, or a template token, run
  `install.ps1 -ClaudeDir <scratch> -NoConsole` or `./install.sh --claude-dir <scratch>` into a
  throwaway folder and confirm every `{{TOKEN}}` resolved and nothing personal leaked in.
- Never commit a `*.local.json`, a `.credentials.json`, an `.env`, or any real path from
  your own machine. `.gitignore` guards the common cases; you are still responsible.

## Reporting bugs and ideas

Open an issue describing what you ran, what you expected, and what happened. A screenshot of
the console view helps. For anything security-sensitive, follow SECURITY.md instead of
opening a public issue.
