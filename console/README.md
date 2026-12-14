# Albert Console

A live, Jarvis-style console for the `/albert` harness. It watches the global run store (`%LOCALAPPDATA%\Albert\agent-runs\` as installed on Windows) and monitors ALL projects' runs from one place. Zero npm dependencies (Node builtins only), binds to 127.0.0.1 only.

**Strictly read-only over the store.** The server never writes to the run store; it only reads and streams what the harness itself produces.

## Run

- Double-click `start.cmd` (starts the server and opens the browser), or
- `node server.mjs` from this directory.

Note that `start.cmd` runs the server in the foreground: closing that console window stops it. For
an always-on instance use the Scheduled Task below.

## Always on (AlbertConsole Scheduled Task)

A Scheduled Task named `AlbertConsole` keeps the server up permanently at
`http://127.0.0.1:4400`. It runs `run-hidden.vbs`, which launches node with no console window.

How it stays alive: the task has two triggers. One starts it at logon. The other is a 1-minute
watchdog repetition; with `MultipleInstancesPolicy = IgnoreNew`, each tick is a no-op while the
server is alive and a revival when it is not, so a crash self-heals within about a minute.
`ExecutionTimeLimit` is `PT0S` (no limit), otherwise the 3-day default would kill it.

The launcher waits on node and propagates its exit code rather than spawning and exiting. That
keeps the task in the `Running` state for as long as the server lives, which is what makes the
watchdog's IgnoreNew check meaningful. Do not "simplify" it back to a fire-and-forget launch.

### Restarting and stopping (read this before using Stop-ScheduledTask)

`Stop-ScheduledTask` does NOT stop the server, and this trips people up. The task's action is
`wscript`, which waits on a `node` child. Stopping the task kills only `wscript`; node survives as
an orphan still holding port 4400. The next start then cannot bind, so the OLD code keeps serving
and edits appear to do nothing. Use the scripts instead, which kill the port owner directly:

```
restart.cmd    # after changing server.mjs, lib/ or public/: kills the port owner, starts a fresh one
stop.cmd       # disables the watchdog first, then kills the port owner (both steps are required)
```

Manual equivalents and inspection:

```powershell
Start-ScheduledTask -TaskName AlbertConsole      # start now, without waiting for a logon
Get-ScheduledTaskInfo -TaskName AlbertConsole    # LastRunTime / LastTaskResult / NextRunTime
Get-NetTCPConnection -LocalPort 4400 -State Listen   # confirm it is serving, and which PID
Enable-ScheduledTask -TaskName AlbertConsole     # undo stop.cmd
Unregister-ScheduledTask -TaskName AlbertConsole -Confirm:$false   # remove entirely
```

Killing the node process alone is not enough to stop it for good: the watchdog revives it within
about a minute. Disable the task first, which is what `stop.cmd` does.

### Fallback when Task Scheduler is unavailable (run-forever.vbs)

Some security policies block scheduled-task creation for non-interactive processes. The fallback
is `run-forever.vbs`: it launches the server hidden and relaunches it within seconds if it dies
(after five consecutive fast exits it gives up, so a squatted port cannot make it spin). Point an
HKCU Run entry at it for start-at-logon:

```powershell
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name AlbertConsole `
  -Value 'wscript.exe "<ConsoleDir>\run-forever.vbs"'
```

Use one mechanism or the other, not both (the loser of the port race would burn its five
retries at every logon). `stop.cmd` handles both: it disables the task if present, kills any
run-forever supervisor, then kills the port owner.

## Flags

| Flag | Default | Meaning |
|------|---------|---------|
| `--port N` | `4400` | HTTP listen port |
| `--host H` | `127.0.0.1` | Listen address. The Docker image uses `0.0.0.0` inside the container and publishes on host loopback. |
| `--store <path>` | `%LOCALAPPDATA%\Albert\agent-runs` when it exists, else `~/.claude/agent-runs` | Run store root (`ALBERT_STORE_ROOT` also sets it) |
| `--agents <path>` | `~/.claude/agents` | Agent definitions dir (`loop-*.md`) |
| `--projects <path>` | `~/.claude/projects` | Claude Code transcripts to tail |
| `--workspace <path>` | `albert-workspace` next to the store | Customers, projects and boards |
| `--runtime <path>` | the store, else `../harness/runtime` | Where `_workspace.mjs` and `_trace.mjs` are loaded from |
| `--world <path>` | `console/world` | The Godot web export served at `/world/` |
| `--allow-board-writes` | off | Lets the BOARD tab add cards and move them among backlog, ready and blocked |
| `--poll MS` | `0` (or `ALBERT_CONSOLE_POLL_MS`) | Also poll the store and workspace, for mounts that do not deliver file events |

`ALBERT_CONSOLE_ALLOWED_HOSTS` adds host names the console answers to. By default it serves
only `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal`, and refuses any other Host
header with 421 (DNS-rebinding guard).

## Views

0. **Home** - the first screen: tiles (needs you, working now, ready, done this week, spend
   today, last 7 days), the NEEDS YOU list with an inline ANSWER, WORKING NOW (each run, its
   crew, what it is doing and its latest thought), every customer and project, INSTRUCT
   ALBERT, emailed instructions WAITING FOR APPROVAL, ATTENTION, UP NEXT, NOTIFICATIONS with
   the email settings, and the recent instructions. See `docs/workspace.md`.
1. **Fleet** - the roster: A.L.B.E.R.T. (the orchestrator) plus every `loop-*` agent, one card
   each, grouped by class, with role, model tier, live status and heartbeat. Use it to see who
   exists and who is busy right now. An **AMBIENT** section lists agent types seen in ad-hoc Claude Code sessions
   (general-purpose, Explore, code-reviewer, ...) which are deliberately kept out of the Graph.
2. **Comms** - live feed of harness events and session events.
3. **Graph** - the harness orchestration screen: A.L.B.E.R.T. at the reactor core, `loop-*` agents as
   hex nodes, connectors flowing gold on activity.
4. **Sessions** - two groups: **harness runs** (goal, tasks, progress notes, ledger, per-iteration
   logs) and **Claude Code sessions** (every session in every project, with a DELEGATION panel).
5. **Board** - the workspace: customers and projects, seven Kanban columns, the dispatcher's state
   (up, down, not launching, usage limit), and each project's schedules and triggers. See
   `docs/workspace.md`.
6. **Trace** - one run as a flame chart of spans, who is working now, and the agents' narration.
   See `docs/tracing.md`.
6b. **Audit** - one agent in full: its definition and system prompt, model, tools and skills
   with file hashes, the customers, projects and runs it worked in, what it was asked and by
   whom (with the task brief), what it asked of others, what it reported, and the Claude
   Code sessions that dispatched it. Filters and Markdown or JSON export. Opened from OPS, an
   agent's Fleet card or a span in Trace. See `docs/tracing.md`.
7. **World** - the Godot office view (`world/`), when its web export is present.
8. **Costs** - tokens and estimated money per customer and project: today, week and month,
   daily spend stacked by customer, budgets with pause and resume, the model tier split and
   the most expensive runs. 7, 30 or 90 days. See `docs/workspace.md`.
9. **Config** - everything you set up, one section at a time: **Customers** (new and edit:
   name, time zone, allowed hours and days, conventions, pause and weekly budgets, floor, its
   projects), **Projects** (new and edit: folder under the projects root, base branch,
   platform, allowed roles, model cap, work-in-progress limit, telemetry, scheduled-run
   policy, per-run limits, spend and floor), **Integrations** (GitHub and ClickUp, sync status,
   SYNC NOW) and **Email** (notifications, events, digest, inbound mail, SEND TEST EMAIL).
   Tokens never appear here: they stay in `.env`. Edits need `--allow-board-writes`.
   **Goals & rules** sets each customer's and project's goals, rules (optionally checked on
   every task) and delivery (base branch, pull requests only, protected branches, who merges),
   with a preview of what every run of the project gets. Email also chooses which projects
   and agents email you, whether a new email tagged with a project waits for you or becomes
   a card at once, and explains the APPROVE, CLOSE, FIX and feedback replies to pull request
   emails. Board cards show the pull requests their runs opened (`PR #42 CI FAIL`). See
   `docs/workspace.md`.
   **Memory** lists each customer's and project's memory entries by kind and status, with
   KEEP, EDIT and DROP for proposals, PIN, RETIRE, RESTORE and FORGET, the budget and
   auto-accept settings, and WHAT A RUN GETS. HOME shows MEMORY TO REVIEW.
10. **Looks** - every agent's look (body, eyes, accessory, style, color) and every customer's
   and project's floor, edited in place, and a MOODS strip that shows any agent in every mood.
   It lives in the CONFIG menu. See `docs/workspace.md`.

Avatars everywhere act out a mood (see `world/README.md`): in Fleet from the agent's spans and
verdicts (asleep after 30 minutes without activity), on board cards from the card's column
(working in progress, waiting when it needs you, angry when blocked, happy for a day after
done), and on HOME from the run's status. People who ask their system for less motion get the
faces without the animation. When a mood changes the avatar pops and shows an emote balloon;
a working avatar gets an idea bulb now and then, a happy one confetti, and an idle one
stretches and looks around.

The rail shows Home, Fleet, Board, Office and Costs; Home opens first. **OPS** opens a menu with Trace, Comms,
Sessions, Graph and Audit; **CONFIG** opens a menu with Customers, Projects, Integrations, Email and
Looks. Each button shows which of its views is open. Arrow keys, Home and End move in a menu,
Escape closes it, and opening one menu closes the other.

The **DARK/LIGHT** button in the top bar switches the theme. The choice is kept in the
browser (`albert.theme`); with none saved, the console follows the system setting. The world
follows the console live.

## Claude Code session tracking

The console tails Claude Code's own transcripts under `%USERPROFILE%\.claude\projects\` (no hooks,
no config, zero added latency, and retroactive over existing sessions). It backfills at boot then
tails from stored byte offsets.

**Privacy is structural.** `lib/transcript-adapter.mjs` is the only module that knows the transcript
schema, and it builds every record from named fields on an allowlist. Prompts, message content, tool
inputs and tool output can never reach the API or the UI. Do not "simplify" it by spreading a parsed
transcript object.

Transcripts are an internal, undocumented format that has already drifted once (the dispatch tool was
renamed `Task` -> `Agent`), and Claude Code prunes the directory on its own schedule. So: keep all
schema knowledge in the adapter, accept both names, and treat the feed as ephemeral, not as history.

**DELEGATION panel**: per session it compares main-context tool use against dispatches, to show
whether the routing policy in your global CLAUDE.md is actually being followed. It reports, it does
not enforce: nothing in Claude Code can force delegation. The `tests` signal is a coarse proxy (it
counts Bash calls by tool name, not what they ran).

## API

- `GET /api/roster`, `GET /api/runs`, `GET /api/runs/:id`, `GET /api/runs/:id/logs/:n/:file`
- `GET /api/sessions`, `GET /api/sessions/:id`
- `GET /events` - Server-Sent Events: `init` snapshot, then `harness`/`state` (run store),
  `session`/`session-state` (Claude Code sessions), and `board`/`workspace`/`dispatcher`/`home`, with
  heartbeats.
- `GET /api/config` - which optional parts are present (`world`, `workspace`, `trace`, `board_writes`).
- `GET /api/workspace`, `GET /api/dispatcher`
- `GET /api/customers/:c/projects/:p/board` - project, roles, board, schedules (trigger secrets never included)
- `POST /api/customers/:c/projects/:p/cards` and `POST .../cards/:id/move` - only with
  `--allow-board-writes` and the header `X-Albert-Board: 1`
- `GET /api/runs/:id/trace` and `GET /api/runs/:id/trace.otlp`
- `GET /api/audit/agents` and `GET /api/agents/:name/audit` (query `run`, `days`, `customer`,
  `project`); `.../audit.md` and `.../audit.json` download it (`harness/runtime/_audit.mjs`)
- `GET /api/looks` (catalog plus every agent's effective look) and `GET /api/looks/:agent`
- `GET /api/backgrounds` (presets, palette, images) and `GET /api/backgrounds/:file`
- `POST /api/looks/:agent` (a partial look, or `{"reset": true}`),
  `POST /api/customers/:c/background` and `POST /api/customers/:c/projects/:p/background`
  (`{"preset", "tint", "image"}`, or `{"clear": true}`). Same guard as the board writes.
- `GET /api/costs?days=30` - the cost report (7 to 90 days)
- `POST /api/costs/controls` (`{"customer", "project"?, "paused"?, "paused_reason"?,
  "week_token_budget"?, "week_cost_budget"?}`) and
  `POST /api/customers/:c/projects/:p/integrations/(github|clickup|wiki)` and `.../integrations/sync`.
  `POST /api/customers/:c/projects/:p/wiki/retry` with `{card}` forgets a failed wiki publish
  so the runner tries again; `/api/setup` lists each project's published `wiki_pages`.
  Same guard as the board writes.
- `GET /api/setup` - one read for the CONFIG view: roles, model tiers, telemetry levels,
  floor presets, the projects root and its folders, every customer in full and every project
  with its roles and integration settings (never a token).
- `POST /api/customers/:c/settings` (`name`, `timezone`, `allowed_hours`, `days`,
  `conventions`) and `POST /api/customers/:c/projects/:p/settings` (`name`, `path` under the
  projects root, `base_branch`, `platform`, `roles`: `allowed_roles`, `model_cap`,
  `telemetry`, `relax_for_schedule`, `wip_in_progress` 1 to 10, `budget`). Roles are checked
  before anything is written. Both need `--allow-board-writes` and the board header.
- `GET /api/customers/:c/goals` and `GET /api/customers/:c/projects/:p/goals` (stored, plus
  `effective` for a project); `POST` either with `{"goals", "rules", "delivery"}` to replace
  them. Same guard as the board writes.
- `GET /api/memory` - every customer's and project's memory, each project's run preview and
  stale entries, and the proposals waiting for you. `GET /api/customers/:c/memory` and
  `GET /api/customers/:c/projects/:p/memory` (the project one adds `preview`); `POST` either
  with `{"action": "add|update|keep|drop|retire|restore|forget|settings", ...}`. Same guard
  as the board writes; an entry that looks like a secret is refused with 400.
- `GET /api/models` - Ollama settings, each background job's route, the last reachability
  check and 30 days of background usage. `POST /api/models` (`{"ollama", "jobs",
  "fallback"}`) saves them; addresses off this machine or the local network get 400.
  `POST /api/models/test` (`{"url"}`) lists the models Ollama has installed. Same guard as
  the board writes.
- `GET /api/playbooks` - every project's playbooks with their ClickUp pages, the starters,
  and the proposals waiting for you. `GET /api/customers/:c/projects/:p/playbooks`, and
  `POST` with `{"action": "add|update|keep|dismiss|archive|restore|starter|run|publish",
  "id"?, "playbook"?, "starter"?, "vars"?, "column"?}`. `run` adds to backlog or ready
  only; `publish` forgets a failed ClickUp publish so the runner tries again. Same guard as
  the board writes.
- `GET /api/home` - the HOME overview (`harness/runtime/_home.mjs`)
- `GET /api/office` - the OFFICE view: every project as a room with its team and each member's mood (`harness/runtime/_office.mjs`)
- `GET /api/office/:customer/:project` - one room up close: the board in lanes, the roles a
  card may ask for, the team feed (your messages, board moves, thoughts, verdicts) and
  `writable`
- `GET /api/instructions`, `POST /api/instructions` (`{"text", "customer"?, "project"?,
  "action": "backlog"|"ready"|"answer"|"steer"|"po", "card"?, "mode"?, "answers"?, "finish"?}`).
  `po` is a message to the Product Owner, answered by the runner; `mode` is `auto` or
  `questions` (ask me first). To answer a todo from the Product Owner, send `answer` with
  `answers` (`{"Q1": "..."}`) and/or `finish: true` (its suggestions for the rest); `text`
  may then be left out.
  `POST /api/customers/:c/projects/:p/cards/:id/dismiss` drops a todo unanswered.
  `POST /api/instructions/:id/accept` (optional `customer`, `project`, `action`, `card`) and
  `.../reject`
- `GET /api/notifications/settings`, `POST /api/notifications/settings` (`enabled`, `to`,
  `events`, `digest_hour`, `timezone`, `inbound`) and `POST /api/notifications/test`.
  The console stores settings and queues a test; the runner sends. Same guard as the
  board writes.
- `GET /world/...` - the Godot web export
