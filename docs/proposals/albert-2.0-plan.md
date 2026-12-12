# Albert 2.0 implementation plan

Date: 2026-12-11. Companion to `albert-next.md`, which holds the analysis and the reasoning.
This file is the build plan: what changes, in what order, with acceptance criteria. Decisions
already taken with the owner:

| Decision | Choice |
|---|---|
| Scope | All four groups: foundations, reliability (rate-limit sleep plus tracing), workspace (customers, projects, roles, Kanban, dispatcher, recurring), Godot world view |
| Run model in Docker Desktop | Full: a runner container dispatches and executes headless runs itself |
| Claude authentication | Bind-mount the host's Claude Code login, read-only |
| Project code | Bind-mount the host projects folder into the runner |

Everything builds on the existing run store, agent roster, `chunk-exec.js`, `_emit.mjs` and
`_inbox.mjs`. Nothing is rewritten for its own sake. The Windows installer keeps working;
Docker becomes the second, cross-platform way to run Albert.

## 0. Target shape

```
docker compose up                      # console on http://localhost:4400, chat on 4401

services
  console   node:22-alpine   console/server.mjs + workspace API + Kanban, Trace, World views
  runner    node:22-bookworm dispatcher (_dispatch.mjs) + Claude Code CLI + git + gh
  chat      python:3.12-slim  existing Chainlit concierge         (profile: chat)
  tempo, grafana               Claude Code OpenTelemetry spans    (profile: otel)

volumes
  ${PROJECTS_DIR}:/projects              bind, read-write   the code being worked on
  ${HOME}/.claude:/host-claude:ro        bind, read-only    login, settings, agents
  albert-store:/store                    named              agent-runs/ (run store)
  albert-workspace:/workspace            named              customers/, workspace.json
  albert-home:/home/albert/.claude       named              runner's own Claude config
```

Why the store is a named volume and not a bind mount: Docker Desktop on Windows does not
deliver inotify events into a container for files the host writes, and the console's
`fs.watch` on the store would go blind. With the runner as the only writer, every write
happens inside the container and `fs.watch` keeps working. The console still polls as a
fallback (the session tailer already does, every 5 seconds).

Why the runner is a separate container from the console: the console is read-only and
holds no credentials, which is the whole security story of `SECURITY.md`. The runner has the
login and shell access to your projects. Keeping them apart keeps that story true.

## 1. Phase F: foundations

Goal: the same code runs on Windows and Linux, has tests, and starts under Docker Desktop.

### F1. Tests (node:test, no dependencies)

- `test/emit.test.mjs`: `writeJson` retry ladder, `withLock` steal-when-stale, run-id
  validation, event shape, `--status` writing both files.
- `test/inbox.test.mjs`: write, list order, reply archives after event, re-delivery on crash
  (simulate by deleting the processed move).
- `test/chunk-exec.test.mjs`: `normalizeRole`, `agentFor` warnings, `topoOrder` cycle guard,
  gate resolution. Extract these helpers into `harness/workflows/lib/routing.mjs` so the
  workflow script imports nothing at runtime but the pure functions are testable.
- `test/server.test.mjs`: `parseFrontmatter`, `parseLedger`, `isUnsafeSegment`,
  `streamNewEventLines` partial-line handling, run detail against `tools/make-demo-data.mjs`.
- `test/transcript-adapter.test.mjs`: the allowlist. Includes the grep assertion from the
  module header: no spread operator in the file.
- `npm test` is `node --test test/`. There is still no `package.json` dependency list; a
  `package.json` with only `scripts` is allowed and added.

Acceptance: `node --test` green on Linux and Windows; CI workflow `.github/workflows/ci.yml`
runs it on both.

### F2. Cross-platform harness

- Every path in `SKILL.md`, the agent prompts and `chunk-exec.js` uses forward slashes.
  Node and git accept them on Windows. The `{{CLAUDE_DIR}}` token stays; the installer stops
  JS-escaping backslashes because there are none.
- `init.ps1` becomes `init.ps1` or `init.sh`, chosen by `project.json.platform`. The
  INITIALIZER writes both when the stack is detectable on both; producers and the verifier run
  "the init script for this platform".
- `chat/launch_run.ps1` gains `launch_run.sh`. The dispatcher (phase W) uses the `.sh` one.
- Worktrees stay at `<repo_parent>/.hx-wt/`; on the bind mount that is `/projects/.hx-wt/`.
  `.gitignore` already covers it.

Acceptance: `/albert` completes a one-task goal against a sample Node project on Linux in a
container, and the existing Windows path still passes the installer dry run from
`CONTRIBUTING.md`.

### F3. Containers

- `docker/console.Dockerfile`: `node:22-alpine`, copies `console/`, runs
  `node server.mjs --store /store/agent-runs --projects /host-claude/projects --agents
  /host-claude/agents --workspace /workspace`. Non-root user. Health check on `/api/runs`.
- `docker/runner.Dockerfile`: `node:22-bookworm`, installs `git`, `gh`, `ripgrep`,
  `@anthropic-ai/claude-code`, Playwright's Chromium for the designer and QA agents, and the
  harness into `/home/albert/.claude` via a small `install.sh` (the Linux twin of
  `install.ps1`, same token substitution). Runs as user `albert`, never root: Claude Code
  refuses `--dangerously-skip-permissions` as root, and the runner should not want it anyway.
- Credentials: entrypoint copies `/host-claude/.credentials.json` into the runner's own
  `~/.claude/` at start (the host file is read-only; Claude Code rewrites it on token refresh,
  so it needs its own copy). On macOS the login lives in the Keychain, not in that file; the
  documented fallback is `claude setup-token` on the host and `CLAUDE_CODE_OAUTH_TOKEN` in
  `.env`. Windows and Linux hosts work with the mount alone.
- Permissions for unattended runs: a `settings.json` baked into the runner that allows the
  harness tool patterns from `SKILL.md` (`Bash(git *)`, `Bash(gh pr *)`, `Bash(npm *)`,
  `Bash(python *)`, `Bash(npx playwright *)`, Read, Write, Edit, Task, Workflow,
  ScheduleWakeup) and denies `Bash(git push --force*)`, `Bash(rm -rf /*)`. Runs launch with
  `--permission-mode acceptEdits`, not bypass. `allow_deploy` and `merge_policy` stay as the
  policy layer above this.
- `docker-compose.yml` with the services and volumes from section 0, `.env.example` with
  `PROJECTS_DIR`, `CLAUDE_DIR`, `TZ`, `ALBERT_PORT`.
- `tools/make-demo-data.mjs` output can be mounted as the store for a demo profile:
  `docker compose --profile demo up`.

Acceptance: on a Windows or Linux host with Docker Desktop, `docker compose up` serves the
console with demo data; with a real login mounted, `docker compose exec runner albert run
"<goal>" --project <name>` completes a run and the console shows it live.

## 2. Phase R: reliability

### R1. Rate-limit detection and sleep (from sleepytoken)

- `harness/runtime/_limits.mjs`: port `COMMON_PATTERNS` plus the Claude-specific patterns
  (`claude ai usage limit`, `\d-hour limit`, `hit the rate limit for this model`, `weekly
  rate limit`, `Rate limited. Pausing`) and `parseReset(text, eventTime)` with the three
  strategies (epoch after `|` or `resets_at`, relative duration, clock time with am/pm rolling
  to the next day). The reference time is always the event's timestamp, never the wall clock.
  Fully unit tested with the message shapes seen in the issue reports.
- `chunk-exec.js`: an agent result whose `blocker` or error text matches becomes
  `{passed:false, rate_limited:true, resets_at}` and the workflow stops dispatching further
  tasks in the chunk (the remaining ones return `blocker: "deferred: rate limit"`).
- `SKILL.md` LOOP step 5: on any `rate_limited` result, write `progress.json.rate_limit =
  {hit_at, resets_at, type}`, emit `run.sleeping --status sleeping`, do not increment
  `stuck_counter`, and `ScheduleWakeup` for `min(resets_at - now + jitter, 3600)` seconds.
  Step 1 (budget guard) gains: if `status == sleeping` and now is past `resets_at`, clear it,
  emit `run.resumed --status running`, and continue with the same chunk.
- Dispatcher (phase W) and the headless runs it launches: parse `system/api_retry` with
  `error: rate_limit` and the undocumented `rate_limit_event` (`resetsAt`, `rateLimitType`) from
  `stream-json`; same sleep logic at the dispatcher level so it stops launching new runs
  until the window resets.
- A `StopFailure` hook with matcher `rate_limit` writes the same `rate_limit` record. It is
  the one hook installed by default in the runner image, because it is the official signal.
- Console: `SLEEPING until HH:MM` pill, world view sleeps, concierge explains it.

Acceptance: a fake agent result containing "You've hit your limit · resets 7pm" with an event
time of 15:00 puts the run to sleep until 19:00 that day, the console shows it, and the run
resumes the same chunk with no stuck strike. Covered by a workflow-level test using a stub
`agent()`.

### R2. Spans in the event stream

- `_emit.mjs` gains `span start <type> <actor> <target> <summary>` which mints and prints a
  `span_id`, and `span end <span_id> --status ok|fail|blocked|rate_limited` which writes
  `duration_ms`. Every event carries `trace_id` (the run id), `span_id`, `parent_id`.
  Existing five-positional calls keep working and are recorded as instantaneous spans.
- `SKILL.md`: the controller wraps every `Task(...)` and `Workflow(...)` in a start and an
  end emit. `chunk-exec.js` passes `--parent <chunk span>` into the emit lines it generates.
- Optional hook `_hook.mjs` (`install.sh --with-hooks`): async, cwd-scoped, appends
  `SubagentStart`, `SubagentStop`, `PostToolUse` as spans using only `agent_id`,
  `agent_type`, `tool_name`, `tool_use_id`, `duration_ms`. Never reads `tool_input`,
  `tool_response` or `last_assistant_message`.
- Console: replace `HOT_MS` and `WORK_WINDOW_MS` with open-span tracking; a `TRACE` tab in
  run detail with an SVG flame chart per wake; `GET /api/runs/:id/trace.json` in OTLP JSON.
- `docker-compose.yml` profile `otel`: Tempo and Grafana, and the runner exports Claude Code's
  native spans with `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`,
  `OTEL_TRACES_EXPORTER=otlp`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318`. The console
  links a run to Grafana by `session.id` when the profile is up.

Acceptance: a demo run renders a flame chart with produce, verify, gate and QA spans nested
under their chunk and wake; no node in the graph stays lit after its span ends.

## 3. Phase W: workspace

### W1. Data layer

```
/workspace/workspace.json                customers[], projects[] (id, customer, path under /projects, platform)
/workspace/customers/<cust>/customer.json name, conventions, allowed_hours, week_token_budget
/workspace/customers/<cust>/projects/<proj>/
  roles.json       allowed_roles, model_cap, extra_gates, tool_denylist, budget
  board.json       columns, wip, cards[]   (schema in albert-next.md 6.2)
  schedules.json   recurring definitions, min_interval_minutes, max_enabled, auto_pause_after_failures
```

`harness/runtime/_workspace.mjs`: the only module that reads and writes these files, with
the same tmp-plus-rename and lock discipline as `_emit.mjs`. Commands: `card add|move|get`,
`project add`, `customer add`, `schedule add|pause|resume`. A card's `goal.md` is rendered
from the card (`goal`, `success_criteria`, `policy`, `initiator`).

### W2. Dispatcher

`harness/runtime/_dispatch.mjs`, run by the runner container's entrypoint, ticks every 60
seconds:

1. Materialize due recurring cards from `schedules.json` (5-field cron, local `TZ`), one
   per firing, id `C-17@<ISO date>`, skipping a firing whose previous run is still active.
2. Reclaim: a card in `in_progress` whose run has no event for `heartbeat_timeout` (default
   30 minutes) and no `sleeping` status goes back to `ready` with a note (Hermes-style).
3. Respect the project's WIP limit, the customer's `allowed_hours`, the weekly token budget,
   and the dispatcher's own `rate_limit` record.
4. Pick the highest-priority `ready` card whose project has no active run. Write the run id
   onto the card first (Paperclip's execution lock), then write `goal.md`, then launch
   `claude -p "/loop /albert --card <id>" --output-format stream-json
   --forward-subagent-text --include-hook-events` in `/projects/<path>` via `launch_run.sh`,
   piping the stream to `iterations/<n>/stream.jsonl` in the run folder.
5. Mirror run status onto the card: `in_progress`, `review` on `pr.opened`, `needs_you` on
   `checkpoint`, `awaiting-deploy-approval`, `stuck`, `sleeping` (with the run's `ask`),
   `done`, `blocked`.
6. `initiator: schedule|event` forces `merge_policy: none` and `allow_deploy: false` unless
   `roles.json.relax_for_schedule` is true.
7. After `auto_pause_after_failures` consecutive failed firings, pause the schedule and open a
   `needs_you` card saying why.

Only the dispatcher moves cards into `in_progress`, `review`, `needs_you` and `done`. People
and the chat move cards among `backlog`, `ready` and `blocked`, and may push a `done` card
back to `ready` with a note, which creates a follow-up task.

### W3. Console

- Workspace API on the console (read-only, as today): `GET /api/workspace`,
  `/api/customers/:c`, `/api/customers/:c/projects/:p/board`, `/schedules`, and SSE
  `board` events when `board.json` changes.
- `KANBAN` view: customer and project selectors, the seven columns, cards with role, model,
  initiator, run status pill, `ask` text, and a link into run detail and the trace.
- Writes go through the chat service or a `albert` CLI in the runner (`docker compose exec
  runner albert card add ...`), never through the console. This keeps the console read-only.
- Chat gains tools `add_card`, `move_card`, `add_schedule`, `pause_schedule`, each validating
  in code as `send_to_albert` does.

### W4. Event triggers

- `_dispatch.mjs` also serves `127.0.0.1:4402/hook/<project>/<secret>` inside the compose
  network for generic webhooks, and polls GitHub with `gh api` for `pull_request.opened` on
  projects that declare it. A trigger creates a `ready` card from a template in
  `schedules.json.triggers[]` with `initiator: event`.

Acceptance: add a customer and project, add a card, watch the dispatcher launch it, see the
card move through the columns to `review`, push it back with a note, see a follow-up task
appear; a cron schedule fires on time and auto-pauses after three failures with a
`needs_you` card.

## 4. Phase G: Godot world view

- `world/` Godot 4 project (GDScript), single-threaded Web export so no cross-origin
  isolation headers are needed. Scenes: `Office` (stations grouped by class around the
  orchestrator core), `Agent` (sprite, state machine idle, walking, working, sleeping,
  bubble), `Packet` (travels a connector per dispatch or verdict), `Board` (mirrors
  `board.json` columns), `Clock` and `Budget` gauges.
- Input: the console forwards every SSE message to `JavaScriptBridge` as one JSON string;
  Godot parses and routes on `type`. Span start moves an agent to a station, span end
  returns it with a green or red stamp; `run.sleeping` puts everyone to sleep until
  `resets_at`; `chat.msg` and `chat.reply` are packets between the user and the core.
- Telemetry levels in `goal.md`: `summaries` (default), `narrated` (producers emit one-line
  `thought` events; the dispatcher also derives them from `--forward-subagent-text`),
  `verbose` (hook metadata, still no prompt or response bodies). The world shows what the run
  chose; the SVG views stay metadata-only.
- Build: a multi-stage `docker/console.Dockerfile` stage on the `godot-ci` image exports
  `world/` to `console/public/world/`; `.wasm` gets the right MIME in `serveStatic`. The
  export is not committed; the repo stays text-only.
- Fallback: if WebGL 2 is unavailable, the `WORLD` button is hidden and the SVG graph remains.

Acceptance: against demo data, agents walk to stations as spans open and return as they close,
packets follow dispatches, and the board columns match the Kanban view; against a `narrated`
run, thought bubbles show the producer's one-liners.

## 5. Order, size and risk

| Phase | Depends on | Size | Main risk |
|---|---|---|---|
| F1 tests | none | 1 week | none; pure functions |
| F2 cross-platform | F1 | 1 week | prompt regressions on Windows; covered by the installer dry run |
| F3 containers | F2 | 1 week | credential handling on macOS (Keychain); inotify on bind mounts (mitigated by the named-volume store) |
| R1 rate-limit sleep | F1 | 3 days | message formats drift; regexes are data, tested, and the hook is the official signal |
| R2 spans | F1 | 1 week | controller forgetting emits; the Workflow label list is the contract |
| W1 data layer | F3 | 3 days | none |
| W2 dispatcher | W1, R1 | 1.5 weeks | unattended permissions; `acceptEdits` plus allowlist, never bypass |
| W3 console Kanban | W1 | 1 week | `app.js` size; split into `views/*.js` modules while adding the view |
| W4 triggers | W2 | 3 days | webhook exposure; loopback and compose-network only |
| G world view | R2 | 2 to 3 weeks | Godot export size and WebGL support; SVG graph stays as fallback |

Total: roughly ten weeks of focused work, shippable after F3 (2.0-alpha: Docker), after R2
(2.0-beta: tracing and sleep), after W3 (2.0: workspace), with G as 2.1.

## 6. What stays out of 2.0

- Multi-vendor handoff (Codex, Gemini) from sleepytoken: it bypasses the escalation ladder.
- Porting the chat from Chainlit to the TypeScript Agent SDK: desirable for a single image,
  not required; the Python service runs as its own compose service.
- Cloud routines: the run store and worktrees are local by design.
- A public webhook endpoint: triggers stay on the compose network.
