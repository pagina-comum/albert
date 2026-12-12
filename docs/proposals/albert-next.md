# Albert: analysis and a proposal for the next version

Date: 2026-12-11. Scope: the whole repo at commit `96db73d`. Written as a design proposal, not
a changelog. Nothing in here has been implemented yet.

## 1. What Albert is today, and where it is strong

Albert is three loosely coupled pieces that share one contract: the run store on disk.

| Piece | Where | What it owns |
|---|---|---|
| Harness | `harness/` (skill, 17 agent prompts, `chunk-exec.js` workflow, `_emit.mjs`, `_inbox.mjs`) | Planning, parallel execution in worktrees, critics, merge, telemetry |
| Console | `console/` (Node, zero deps, 3.6k lines of vanilla JS front end) | Read-only HUD over the run store plus Claude Code transcripts |
| Chat | `chat/` (Chainlit + Claude Agent SDK) | Concierge over the store, inbox steering, launching runs |

Things that are genuinely good and worth keeping as invariants:

- **Durable state on disk, thin controller.** `progress.json` is the resume anchor, every unit of
  work is a fresh subagent, and the planner's `tasks.json` is independently verifiable. This is
  the correct shape for long-horizon agents and it is why the loop survives context resets.
- **Producers never grade themselves.** Verifier, QA, skeptic and review gates are separate
  agents with a "dead critic is a FAIL" rule in `chunk-exec.js`. That rule is rare and valuable.
- **Role routing with loud failure.** `normalizeRole` plus `role_warnings` turned a silent
  misroute (35 of 74 tasks on the real store) into a visible planning defect.
- **Privacy as structure.** `transcript-adapter.mjs` is the only module that knows the transcript
  schema, builds every record from named fields, and contains no spread operator by design.
- **Atomic, lock-protected store writes.** `_emit.mjs` handles Windows EPERM-on-rename and the
  index.json read-modify-write race with measured numbers in the comments.
- **The inbox contract.** Reply-then-archive gives at-least-once delivery, and a steer can never
  weaken a gate.

## 2. Where it is weak

Ordered by how much they limit the four things you asked for (visual world, tracing, recurring
work, multi-customer structure).

1. **No tests, anywhere.** 8.5k lines of code and zero automated checks. `node --check` passes
   on every file, but `_emit.mjs` locking, `parseLedger`, `normalizeRole`, `topoOrder`, the SSE
   offset logic and the transcript allowlist are all pure functions begging for `node:test`.
   Every proposal below gets riskier without this.
2. **Hard Windows coupling in the harness prompts.** `chunk-exec.js` builds paths with `\\`,
   worktrees land in `<repo_parent>\.hx-wt\`, the skill writes `init.ps1`, and the verifier runs
   `init.ps1`. A Linux or macOS user cannot run a goal at all. The console is already portable;
   the harness is not. Fix: an `init` script per platform (`init.ps1` and `init.sh`) and a
   `path.join`-style helper string in the prompts instead of literal separators.
3. **Telemetry is a flat event log, not a trace.** Events carry `run_id`, `task_id`, `chunk`,
   `actor`, `target`, `summary`. There is no `span_id`, no `parent_id`, no duration, no
   start/end pairing. The console infers "working" from a 10-minute window
   (`WORK_WINDOW_MS`) because nothing tells it when an agent actually finished. That heuristic
   is the root cause of stale nodes in the graph and is exactly what tracing fixes.
4. **Emits are advisory and agent-driven.** `producePrompt` asks the producer to run the emit
   command "at start". A producer that forgets, or that is killed, leaves no trace. The one
   place that cannot forget is the workflow script, but Workflow scripts have no shell access,
   so the emit is delegated to the agent being measured. The fix is to have the controller (the
   /albert skill, which does have Bash) emit `dispatch` and `return` around each `Workflow` call
   and to add hook-based emits (see section 4) as a second, independent source.
5. **The console reads only metadata.** By design it never sees what an agent is thinking or
   writing. That is the right default for a dashboard that watches every project on a box, but
   it is also why the graph cannot show "what they are thinking, writing, doing". Section 3
   proposes an explicit, run-scoped opt-in that does not touch the transcript adapter.
6. **One run at a time, one project per run, no tenancy.** `index.json` has a single
   `active_run_id`, `start_albert_run` refuses while one is running, and there is no notion of
   customer or project above a run. Recurring work and a Kanban need a layer above runs
   (section 6).
7. **No rate-limit awareness.** When the Claude plan window is exhausted the loop just fails
   its next dispatch, `stuck_counter` climbs, and three wakes later the run is marked `stuck`
   for a reason that has nothing to do with the task. Section 5.
8. **Smaller things.** `app.js` is a 3.6k-line single file with view code, graph geometry and
   normalizers interleaved. The chat requires Python 3.12 pinned to Chainlit, a heavy dependency
   for a 400-line service; the Agent SDK is available for TypeScript, so the chat could be a
   fourth zero-dep Node service behind the same console. `SECURITY.md` is honest about the
   undocumented usage endpoint; the code has already removed it, so the doc can be trimmed.

## 3. A Godot "world view" for the agents

### 3.1 Why Godot and what it buys you

The current graph is an SVG radial of hex nodes that pulse. It is good at "who is lit", poor at
"what is happening and where". A game engine gives you a scene graph, tweened motion, particles,
camera, z-ordering, text bubbles and a 60 fps loop for free, and Godot in particular is MIT,
small (a web export is ~15 MB), scriptable in GDScript or C#, and exports to a browser canvas.
The docs' stable branch is 4.8 at the time of writing, and everything below is Godot 4.x API.

What you can show that the SVG cannot:

- Agents as sprites at desks or stations grouped by class (planner, producers, critics,
  maintainers) around the orchestrator, walking to a task card when dispatched, returning with
  a green or red stamp when the verdict lands.
- Speech bubbles with the live `summary` of the latest event, and (opt-in) a scrolling
  "thought" ticker above an agent's head for what it is currently doing.
- Message packets travelling along the connectors for `producer.dispatched`,
  `verify.result`, `gate.result`, `qa.result`, `chat.msg`, `chat.reply`.
- A task board in the world: one card per task, moving between columns as status changes.
- A clock and a budget gauge, with the rate-limit "sleep" state rendered as literally everyone
  going to sleep until `resets_at`.

Precedent: `pknull/ccworkspace` ("Inference Inc.", Godot 4.5, MIT, alpha) does exactly this
for Claude Code by reading transcripts; agents "spawn, claim desks, and type away". It reads
transcript content, which Albert's privacy contract forbids, so it is a visual reference, not a
code base to adopt. The broader genre (pixel-agents, Claude-Office, Clawffice, Claude Town) is
all transcript-driven or hook-driven; none consumes a harness event stream, which is Albert's
advantage: it already has structured, role-aware events.

### 3.2 Three ways to feed it, in order of preference

**A. Web export embedded in the existing console (recommended first).** Godot's `JavaScriptBridge`
singleton exists only in Web exports and lets the game call page JavaScript and receive
callbacks via `create_callback` and `get_interface`. The console already has one `EventSource`
on `/events`. Add a fifth view, `WORLD`, that mounts the exported canvas and forwards every
`harness`, `session` and `state` SSE message into Godot with one call. No new server, no new
port, no CORS, the privacy boundary stays exactly where it is, and the web export runs
single-threaded so it needs no cross-origin-isolation headers. Cost: the Godot export files
(wasm, pck, js) are the first binary assets in a repo that has none, and they must be rebuilt
from a `world/` Godot project kept in the repo.

**B. Desktop Godot client reading the store directly.** `FileAccess` can open any absolute path
on desktop, so a native client could tail `events.jsonl` itself with no server. Attractive for
a second monitor, but it duplicates the console's parsing and would bypass the console's
allowlist if it ever read transcripts. Keep it to the harness event files only.

**C. Desktop Godot client over the console API.** `HTTPClient.read_response_body_chunk` can
consume a `text/event-stream` body while in `STATUS_BODY`, and there is a community
`HTTPEventSource` addon, but SSE in Godot is a known rough edge. A `WebSocketPeer` client is
cleaner; the console would need a WebSocket upgrade handler written on `node:http` plus
`node:crypto` (about 120 lines, still zero deps). Do this only if B or A prove insufficient.

### 3.3 What the event stream must gain for the world to be legible

The world needs state transitions, not pulses. Today an agent "works" until a 10-minute window
expires. Add to `_emit.mjs`:

```
span_id      unique per dispatch, generated by the controller
parent_id    the chunk span, which has the run span as its parent
phase        start | end
status       ok | fail | blocked | rate_limited (on end)
duration_ms  on end
```

With start/end pairs the world knows exactly when a sprite sits down and when it stands up,
and the SVG graph can drop `WORK_WINDOW_MS`. This is the same change tracing needs, so it is
one piece of work serving both.

### 3.4 Showing "what they are thinking and writing" without breaking the privacy contract

The transcript adapter must stay text-blind: it watches every project on the machine. The
correct channel for richer content is the harness's own event stream, which is scoped to a
run the user explicitly started. Two levels, both opt-in in `goal.md`:

- `telemetry: summaries` (default today): the 80-char `summary` already emitted.
- `telemetry: narrated`: the controller asks each producer to emit a `thought` event
  (one sentence, max 200 chars) at each major step: "reading project.json", "writing
  tests for pagination", "build failed, retrying". These are written by the agent, into the
  run's own `events.jsonl`, and surfaced only for that run. Nothing reads transcripts.
- `telemetry: verbose` (off by default, per run, with a warning): a `PostToolUse` hook scoped
  to the run's project writes tool name plus a truncated file path or command for the
  "writing" ticker. Still no prompt or response bodies.

The world view renders whatever level the run chose. The Fleet, Comms and Graph views stay
metadata-only.

## 4. Agent tracing

### 4.1 The model

A run is a trace. Each wake is a span. Each `Workflow` call is a span whose children are the
produce, verify, gate, QA and merge agent calls. Each agent call is a span whose children are
tool calls. Give every event a `trace_id` (= run id), `span_id`, `parent_id`, and `phase`.
This is the W3C and OpenTelemetry shape; it costs four fields.

### 4.2 Three independent sources, reconciled by span id

1. **Controller emits** around `Task(...)` and `Workflow(...)` in the skill. Always present,
   because the controller cannot forget them the way a producer can. Give the controller a
   `node _emit.mjs span start|end` subcommand that mints and returns the span id.
2. **Hook emits.** Claude Code hooks can live in the user-level `~/.claude/settings.json`
   (scope: all projects) and a command hook with `async: true` runs in the background without
   blocking. `SubagentStart` delivers `agent_id` and `agent_type`; `SubagentStop` adds
   `agent_transcript_path` and `last_assistant_message`; `PostToolUse` carries `tool_name`,
   `tool_use_id` and `duration_ms`; `TaskCreated` and `TaskCompleted` exist too. A single
   async hook script (`_hook.mjs`, zero deps) that appends to the active run's `events.jsonl`
   when, and only when, the hook's `cwd` is inside a run's `project_path`, gives agent and
   tool spans with real ids and durations, and never blocks the agent. The README currently
   says "no hooks in your critical path"; an async, cwd-scoped, append-only hook keeps that
   promise in spirit, and it should remain optional (`install.ps1 -WithHooks`). The hook must
   read only the named fields above and never `tool_input`, `tool_response` or
   `last_assistant_message`, so the console's privacy posture is unchanged.
3. **OpenTelemetry export.** Claude Code emits OTel metrics and events behind
   `CLAUDE_CODE_ENABLE_TELEMETRY=1`, and spans behind `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`
   with `OTEL_TRACES_EXPORTER=otlp`, to any OTLP endpoint. The span set is already the shape we
   want: `claude_code.interaction` as root, `claude_code.llm_request` (model, tokens,
   `status_code` on failure) and `claude_code.tool` (`tool_name`, `duration_ms`, `tool_use_id`),
   all carrying `agent_id` and `parent_agent_id` for subagents. For users who already run
   Grafana, Jaeger or Tempo, document the env vars and ship a `docker-compose.otel.yml` with
   Tempo and Grafana. The console should not try to be a tracing backend; it should link out
   to one when it is present. Note these exporter variables are ignored in a repo's
   `.claude/settings.json`; they must be set in the environment or managed settings.

### 4.3 In the console

- A **TRACE** tab in the run detail: a flame chart per wake (SVG, same zero-dep rule), built
  from the start/end pairs. Click a span to see its events, verdicts and evidence paths.
- Replace the time-window heuristics (`HOT_MS`, `WORK_WINDOW_MS`) with open spans.
- Export: `GET /api/runs/:id/trace.json` in OTLP JSON so a run can be dropped into any viewer.

## 5. Rate limits: sleep instead of fail

### 5.0 What sleepytoken and its neighbours do

The repo you meant is almost certainly `erkamyaman/sleepytoken` (Rust, MIT, created
2026-12-08, already past 800 stars). Its pitch is "your usage resets at 3am with 40% unused,
spend it while you sleep": it runs several coding agents in parallel overnight, and when one
hits its limit it hands the task to another agent and brings the first back when its window
resets. The limit handling is the part worth borrowing:

- **Two detection paths.** Before and between runs it reads the agent's own session logs:
  for Claude it scans the six newest `~/.claude/projects/**/*.jsonl` files, walks the tail in
  reverse, and treats a line with `isApiErrorMessage` or a non-null `error` as a limit if it
  matches its regex set, taking the reset time from the line's own `timestamp`. During a run
  it spawns `claude -p` with stdout and stderr merged into one log and regex-matches the last
  3000 characters after exit; a clean exit with more than 4 KB of output can never be
  mistaken for a limit.
- **Reset parsing** (`parse_reset`) tries, in order: an epoch after `|` or `resets_at`
  (Claude's `Claude AI usage limit reached|<epoch>` form), a relative duration after "try
  again in / resets in", then a clock time after "resets / until" with am/pm, rolling to the
  next day when the time has passed. Unparseable means a fixed `retry_minutes` fallback.
- **Resume is file-based, not session-based.** It never uses `--resume` or `--continue`. The
  task goes back to `pending`, the agent that was limited is recorded in `limited_by`, another
  agent may take over by reading the task's `NOTES.md`, and a git checkpoint is committed
  after every run and at 1% remaining quota. That is the same durable-state-on-disk
  philosophy as Albert's run store, which is why the two compose well.
- **A bug worth knowing.** Its first release used wall-clock time instead of the event's
  timestamp when parsing "resets 5pm", so a stale message blocked Claude for up to seven days
  (issue 41, fixed Dec 10). Albert must key reset times to the event timestamp too.

Other tools in the same space and their signal: `terryso/claude-auto-resume` probes with
`claude -p 'check'` and parses the epoch after `|`; `saaranshM/unsnooze` uses the
`StopFailure` hook plus tmux scraping and resumes by session id; `claude-powernap` polls the
same undocumented usage endpoint `/usage` reads, which Albert's own `usage-adapter.mjs`
already rejected as fragile and a bot-protection bypass. Anthropic's desktop app now ships
an "auto-continue when limits reset" checkbox, and there are open CLI feature requests for
the same, so a native solution may arrive; design Albert's version so it can be switched
off when it does.

What Albert should take: the regex set and `parse_reset` logic (port to `_limits.mjs`, zero
deps, with tests), the event-timestamp rule, and the "requeue, do not fail" outcome. What it
should not take: the multi-vendor handoff. Albert's critics and gates assume one model family
with known tiers; handing a half-done task to Codex would bypass the escalation ladder.

### 5.1 What happens today

A dispatch during an exhausted plan window fails. The workflow records `passed:false` with a
blocker that mentions neither limits nor a reset time. The controller counts a stuck
iteration. Three such wakes mark the run `stuck`, which is wrong and wastes a human's
attention.

### 5.2 The signals, best first

1. **`StopFailure` hook with matcher `rate_limit`.** The hooks reference lists `StopFailure`
   as an event and `rate_limit` as one of its matchers. A hook fires when the session's turn
   fails for that reason, in the interactive session the harness runs in. This is the signal
   to build on: it is official, it is JSON on stdin, and it needs no text matching.
2. **Headless `system/api_retry`.** In `claude -p --output-format stream-json` the documented
   system message `api_retry` carries `attempt`, `max_retries`, `retry_delay_ms`, `error_status`
   and `error`, where `error` can be `rate_limit`. Issue reports also show an undocumented
   `rate_limit_event` with `status: "rejected"`, a `resetsAt` epoch and a `rateLimitType`
   such as `five_hour`, followed by an assistant message with `error: "rate_limit"` and HTTP
   status 429. Treat `resetsAt` as a bonus when present, never as required.
3. **Message text.** "You've hit your limit · resets 7pm" and variants. Stable enough for a
   regex fallback, and the only signal available to an agent reporting a blocker in prose.

### 5.3 Proposal

- **Detect in the workflow.** In `chunk-exec.js`, treat an agent result whose blocker or error
  text matches the rate-limit shape as `rate_limited`, not `failed`. Return it as such.
- **Record in the store.** The controller writes `progress.json.rate_limit = {hit_at,
  resets_at, type}`, emits `run.sleeping` with `--status sleeping`, and calls
  `ScheduleWakeup` with `delaySeconds` = seconds until `resets_at` plus a small jitter, up to
  the tool's one-hour clamp (so it may take several quiet wakes). `stuck_counter` is not
  incremented while sleeping.
- **Wake and resume.** On the next wake with `status: sleeping`, re-check: if now is past
  `resets_at`, clear the field, emit `run.resumed`, and re-dispatch the same chunk. The task
  state is unchanged because nothing passed or failed.
- **Show it.** The console pill gets a `SLEEPING until 19:00` state and the world view puts
  everyone to sleep. The chat concierge reports it as a reason, not a failure.
- **Pre-check (optional).** Before a large chunk, the controller may run `claude -p` with a
  trivial prompt to probe for a `rate_limit_event` and sleep pre-emptively rather than burning
  a worktree setup on a dispatch that will be rejected.

Note the headless-mode billing caveat: reports say `claude -p` and Agent SDK calls move to a
separate credit bucket from June 2026. The concierge and the probe are headless; the harness's
own subagents run inside the interactive session. The two can hit different limits, so the
detector must key on the event, not on an assumption about which bucket is exhausted.

## 6. Customers, projects, roles and a Kanban

(Research notes on the external project are in section 6.5.)

### 6.1 The missing layer

Today the hierarchy is `run -> chunk -> task`, and the run is the top. You want
`customer -> project -> board -> task`, with roles (agents) assigned per project and runs
becoming an execution detail. Keep the run store exactly as it is; add one directory above it.

```
~/.claude/albert/
  workspace.json                  # customers and projects registry
  customers/<cust>/customer.md    # who they are, conventions, tone, allowed hours
  customers/<cust>/projects/<proj>/
    project.json                  # path, git root, stack, verify commands (what project.json holds today)
    roles.json                    # which producers and critics this project uses, model caps, extra gates
    board.json                    # the Kanban: columns, cards, WIP limits
    schedules.json                # recurring work (section 7)
  agent-runs/                     # unchanged: one run per card execution
```

### 6.2 The board

`board.json` is the source of truth; the console renders it and the chat edits it.

```json
{ "columns": ["backlog", "ready", "in_progress", "review", "needs_you", "done", "blocked"],
  "wip": { "in_progress": 3 },
  "cards": [
    { "id": "C-17", "title": "Add pagination to users API", "column": "ready",
      "role": "worker", "model": "sonnet", "priority": 2,
      "goal": "...the goal.md text when this card runs...",
      "success_criteria": "...acceptance criteria, copied into goal.md...",
      "policy": { "merge_policy": "none", "allow_deploy": false, "stop_after": "first_pr" },
      "initiator": "human", "recurring": false, "ends_when_met": true,
      "recurrence": null, "triggers": [], "ask": null,
      "run_ids": [], "labels": ["api"], "created": "2026-12-11T10:00:00Z" }
  ] }
```

Rules that keep it honest:

- A card moves to `in_progress` only when the dispatcher starts a run for it; `review` when
  the run opens a PR; `needs_you` when the run hits `checkpoint`, `awaiting-deploy-approval`,
  `stuck` or `sleeping`, with the run's one-line `ask` on the card; `done` when the run status
  is `done` and the PR is merged or `merge_policy` is `none`; `blocked` mirrors
  `budget_exhausted` and a dispatcher refusal (WIP limit, allowed hours, budget).
- Humans and the chat may move cards between `backlog`, `ready` and `blocked`. Only the
  dispatcher moves cards into `in_progress`, `review` and `done`. Same spirit as "a steer never
  weakens a gate".
- A card's `goal` becomes `goal.md`; a card's `policy` is merged over the project's defaults.

### 6.3 Roles per project

`roles.json` lets a customer's project say "no `devops` tasks, `designer` always gets the
`a11y` gate, cap at `sonnet`". The planner reads it and refuses roles not in the list;
`chunk-exec.js` already has the `GATE_ALIAS` machinery to honor extra gates.

### 6.4 The dispatcher

A small supervisor (`_dispatch.mjs`, zero deps, run by the same always-on task that keeps the
console alive) that, once a minute: takes the highest-priority `ready` card whose project has
no active run and whose WIP limit is not hit, writes `goal.md` from the card, and launches
`claude -p "/loop /albert --card <id>" --output-format stream-json --forward-subagent-text
--include-hook-events` in that project directory via the existing `launch_run.ps1`. Those two
flags are why the dispatcher is also the cleanest feed for the world view's `narrated` level:
the stream already contains each subagent's text and every hook event, so the dispatcher can
turn them into `thought` and span events for that run without anyone reading transcripts. This is the piece that lets agents "keep working" without a human typing
`/albert` for each goal. The one-active-run-per-store constraint becomes one-active-run-per-
project, which the store already supports because runs are keyed by run id.

### 6.5 open.bot (CopilotKit OpenBot): what it has, and what to borrow

You pointed at `open.bot`, which is CopilotKit's OpenBot (MIT, Bun plus Hono API, React UI,
PostgreSQL, LangGraph TypeScript engine by default, any AG-UI endpoint as a Bot). Its model,
from its README, `docs/how-openbot-works.md`, `docs/coworkers.md`, `docs/routines.md` and the
OpenAPI sources under `api/openapi/`:

| OpenBot concept | What it is | Albert equivalent |
|---|---|---|
| Organization | Tenant. Every REST path is `/api/v2/organizations/{org}/...`, `default` holds everything pre-tenancy, members have roles, non-members get 404 not 403 | **Customer** (`customers/<cust>/`) |
| Bot | A durable profile with `name`, `title`, `role_description`, `instructions`, `visibility`, `isolated` computer, owner; declared in a tenant package `agents.yaml` as `built-in`, `remote-ag-ui` or `remote-mastra`, each with a `skills` list | A **role** in `roles.json`: the producer or critic agent, its model cap, its extra gates |
| Standing role | Sent as the first system message of every run, `standing-role:<bot id>`; "a role grants nothing", tool grants are separate | Agent prompt plus the tool allowlist in the agent's frontmatter, which Albert already separates |
| Team Bot | A Bot published to named people, groups or teams; uses each person's own app accounts | A role shared across a customer's projects |
| Delegation | `BotDelegation {mode, model, effort, instructions, agentIds}`: the agents a Bot hands work to, in order, first is default | The haiku, sonnet, opus escalation ladder, per task |
| Routine | `{botId, cron, timezone, instruction, conversation, enabled, goalId}`; 15-minute floor, 20 enabled per person, ten consecutive failures switch it off; every run is a `RoutineRun {status, stopReason, startedAt, finishedAt, error, source}` | A **recurring card** (section 7) |
| Goal | `{title, instruction, successCriteria, progress, status, recurring, endsWhenMet, subscriptions}`; triggers from webhook, GitHub, Linear, Sentry, PagerDuty, email, Slack; a run reports progress and only `complete_goal` ends it | A **card with acceptance criteria** that may be re-run by events; maps directly onto `goal.md` acceptance criteria |
| Check-in (Proactivity) | A Bot "only tells you": watches a source every 1, 4, 12 or 24 hours and raises `CheckInItem`s with feedback | A read-only QA sweep card that files bugs to `backlog` instead of fixing |
| Tasks list | One ranked list per person: `TaskListEntry {kind, state, speed (now or today), rank, bots, waitingOn, looksDone, ask}` with counts `needsYou`, `beingHandled`, `done`, plus `keep-open` to say a task is not done | The Kanban columns, and the `Needs you` column in particular |
| Approvals and Cedar policy | Fail-closed rules on `tool.name`, `command`, `file.*`, `run.*`, `initiator.*`; "a rule can refuse a scheduled routine what it would allow a person"; forbid before permit, missing policy permits nothing | `allow_deploy`, `merge_policy`, the steer-cannot-weaken-a-gate rule. Albert has the right instincts but encodes them in prose |
| Activity and audit | Everything a Bot ran, read, saved, was refused; the gateway writes the audit row before acting | `events.jsonl`, which is after the fact and optional |

Two things OpenBot deliberately does not have: a Kanban board (its Tasks list is a ranked
list with states and a morning brief, not columns), and git worktrees, verification or merge
flow. It is an enterprise "AI coworker" surface over conversations, apps and a browser
computer; Albert is a software-delivery harness. They are complementary, which is why the
workspace layer in 6.1 borrows OpenBot's nouns rather than its code.

Borrow these, concretely:

1. **Organization -> Customer, tenant package -> customer folder.** OpenBot seeds a tenant from
   a directory of YAML (`TENANT_PACKAGE_DIR`, one file per Bot under `agents/`). Albert's
   `customers/<cust>/` should seed the same way: `customer.json` plus one role file per agent,
   so a new customer is a folder you copy, not a UI you click through. Keep JSON, not YAML:
   Node has no built-in YAML parser and the zero-dependency rule stands.
2. **Role plus grant, kept apart.** A Bot's role is prose, its powers are grants. Albert's
   `roles.json` should hold `allowed_roles`, `model_cap`, `extra_gates` and `tool_denylist`
   per project, and the planner should refuse a role not in the list the way OpenBot refuses an
   unknown `agent.type`.
3. **Routine semantics.** The 15-minute floor, the per-person enabled cap, and "ten failures
   in a row switch it off" are exactly the guardrails recurring cards need. Add
   `schedules.json.max_enabled`, `min_interval_minutes: 60` (Albert runs are heavier than a
   chat turn), and `auto_pause_after_failures: 3`. Record every firing as a run with `status`
   and `stop_reason`, which the run store already does.
4. **Goals with `successCriteria`, `recurring` and `endsWhenMet`.** A card gains the same two
   booleans. `endsWhenMet` is Albert's `done` stopping rule; `recurring` says a passing run
   does not retire the card, it waits for the next firing or event. OpenBot refuses both at
   once; so should the dispatcher.
5. **Event triggers on cards.** OpenBot's goal triggers are the natural shape for "when a PR
   opens, review it" or "when Sentry fires, open a fix card". The dispatcher can accept a
   local webhook (`127.0.0.1` only, like everything else) and GitHub events via the existing
   `gh` CLI polling rather than a public endpoint.
6. **`initiator` in policy.** A run started by a schedule should face stricter gates than one
   a human typed. Add `initiator: human | schedule | event` to `goal.md` and let the
   controller force `merge_policy: none` and `allow_deploy: false` for `schedule` and `event`
   unless the project's `roles.json` explicitly relaxes it.
7. **`looksDone` and `keep-open`.** OpenBot lets a person say "not done yet" and tracks what a
   Bot claims is done against what the person accepts. That is Albert's premature-victory
   problem seen from the human side: the KANBAN view should let you push a `done` card back to
   `ready` with a note, which becomes a new task with the note as its description.
8. **Tasks list states as columns.** `needsYou`, `beingHandled`, `done` map onto the board;
   `Needs you` should be a first-class column fed by `checkpoint`, `awaiting-deploy-approval`,
   `stuck` and `sleeping`, with the `ask` text (what the run needs from you) on the card.
9. **Audit before action.** OpenBot writes the audit row before the gateway acts. Albert's
   `producer.dispatched` emit is supposed to happen "at start" but is delegated to the agent.
   The span-start emit from the controller (section 4) is the same fix: the record exists
   before the work does.

Other projects checked while identifying the referent, for completeness:
`nightly-labs/openbot` (desktop AI teammates, PolyForm NC, Kanban only as feature requests
10120 and 15234), `paperclipai/paperclip` (companies, projects, goals, issues, agent job
descriptions, execution locks, routines), Hermes Agent's built-in Kanban (SQLite per board,
60-second dispatcher, heartbeat reclaim), and `warOnSaaS/agent-kanban` (clients as top-level
folders). Paperclip's execution lock and Hermes's heartbeat reclaim are still worth taking for
the dispatcher in 6.4; the rest is covered by OpenBot's model above.

## 7. Recurring tasks

Three mechanisms exist in Claude Code and they suit different needs:

| Mechanism | Runs where | Survives closing the terminal | Good for |
|---|---|---|---|
| In-session `/loop` and scheduled wakeups | the live session | no | what Albert does today: self-paced iteration inside one run |
| Desktop scheduled tasks | your machine, needs the desktop app open | yes while the app runs | nightly or weekly jobs on your own repos |
| Cloud routines (`/schedule`) | Anthropic's cloud | yes | repos reachable from the cloud, no local state |

Details that matter for the choice: in-session tasks fire only while the session is running
and idle, expire 30 days after creation, and are restored by `--resume`; desktop tasks persist
as a `SKILL.md` under `~/.claude/scheduled-tasks/<task-name>/`, run only while the app is open,
and catch up one missed run; cloud routines refuse anything more frequent than hourly and run
cron hours in UTC unless prefixed with `CRON_TZ=`.

Albert's run store is local and the harness needs local worktrees, so the desktop app or a
local supervisor is the fit. The dispatcher below is the supervisor option; if you prefer not
to run one, each recurring card can be mirrored as a desktop scheduled task whose `SKILL.md`
is `/albert --card <id>`. Proposal: a card may carry `recurrence` as a 5-field cron expression,
and the dispatcher from 6.4 materializes a fresh `ready` card from it when the expression
fires (`C-17` becomes `C-17@2026-12-12`). Typical recurring cards:

- "Every weekday 07:30: pull `develop`, run the full test suite, open a PR for any lint
  autofix, report regressions." (`worker`, `merge_policy: none`)
- "Every Monday: dependency audit, open one PR per safe minor bump." (`devops`,
  `allow_deploy: false`)
- "Nightly: QA sweep of the staging URL, file bugs as cards in `backlog`." (`loop-qa` as a
  producer, which is a new allowed role for recurring cards only)

Guardrails for recurring work, several taken from OpenBot's routines: a per-customer
`allowed_hours` window; a weekly token budget on the project (`roles.json.budget.week_tokens`)
that the dispatcher checks before launching; a minimum interval and a cap on enabled recurring
cards per project; automatic pause after three consecutive failed firings, with a `Needs you`
card explaining why; `initiator: schedule` forcing `merge_policy: none` and `allow_deploy:
false` unless the project relaxes it; and the rate-limit sleep from section 5 so an overnight
run that hits the window waits instead of burning a stuck strike.

## 8. Suggested order of work

1. Tests for the pure functions in `_emit.mjs`, `_inbox.mjs`, `chunk-exec.js` helpers,
   `server.mjs` parsers and `transcript-adapter.mjs` (node:test, no deps). One week, no new
   features, de-risks everything after.
2. Span fields in `_emit.mjs` plus controller start/end emits; drop the time-window heuristics
   in the console. Immediately improves the existing graph.
3. Rate-limit detection and `sleeping` status.
4. Cross-platform harness (`init.sh`, path helper), because the Godot world and the dispatcher
   will attract non-Windows users.
5. The workspace layer: `workspace.json`, `board.json`, `roles.json`, a KANBAN view in the
   console, chat tools to add and move cards, the dispatcher.
6. `recurrence` on cards.
7. The Godot `world/` project and the embedded WORLD view, driven by the span events, with the
   `narrated` telemetry level.
8. Optional: hook-based tool spans and the OTel compose file.
