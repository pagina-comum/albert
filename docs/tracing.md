# Tracing: who did what, for how long, on whose behalf

Every run is a trace. Its id is the run id. Every unit of work in it is a span with a
parent, so the console can draw a flame chart, and Grafana or any OTLP backend can store it.

## The span model

Events in `<run>/events.jsonl` gained five fields:

| Field | Meaning |
|---|---|
| `trace_id` | The run id. |
| `span_id` | Stable id of the unit of work. |
| `parent_id` | The span that caused it. |
| `phase` | `start`, `end` or `instant`. |
| `span_status` | On `end`: `ok`, `fail`, `blocked` or `rate_limited`. `duration_ms` is computed from the matching start. |

Span ids are deterministic, so a resumed or retried run continues the same tree instead of
starting a new one:

| Span | Id | Parent |
|---|---|---|
| Wake | `w<n>` | (root) |
| Chunk | `c-<chunk>-<n>` | the wake |
| Produce | `p.<chunk>.<task>.<tier>` | the chunk |
| Verify | `v.<chunk>.<task>.<tier>` | the chunk |
| Gate (critic) | `g.<chunk>.<task>.<gate>` | the chunk |
| QA, cleanup | `q.<chunk>...`, `k.<chunk>...` | the chunk |
| Any subagent (hook) | `a-<agent_id>` | open span of the run |

## Where spans come from

1. **The controller and the executor.** The `/albert` skill and `chunk-exec.js` emit span
   starts and ends through `_emit.mjs`. The start is written before the work, as open.bot's
   gateway writes its audit row before acting. A crash therefore leaves an open span, which
   the trace shows as **abandoned**, not silence.

   ```
   node _emit.mjs span start <run> produce worker T3 "T3 on sonnet" --span p.c2.T3.sonnet --parent c-c2-1
   node _emit.mjs span end   <run> p.c2.T3.sonnet --result ok --summary "T3 passed"
   ```

   `span end` copies type, actor, target and parent from the matching start line.

2. **The tracing hook (optional).** Install it with `install.ps1 -WithHooks` or
   `./install.sh --with-hooks`; the Docker runner always has it. It is an `async` Claude
   Code hook, so it never slows a session. It records:
   - `SubagentStart` and `SubagentStop` as `agent.run` spans.
   - `PostToolUse` as `tool.used`, only at `telemetry: verbose`.
   - `StopFailure` with matcher `rate_limit`, which marks the run `sleeping` until the reset.

   It reads only allowlisted metadata (event name, session, agent id and type, tool name,
   duration, error type). It never reads `tool_input`, `tool_response` or message text, and
   it always exits 0.

3. **Claude Code's own OpenTelemetry.** Set `CLAUDE_CODE_ENABLE_TELEMETRY=1` and the
   `OTEL_*` variables (see [docker.md](docker.md)), and Claude Code exports its own
   telemetry to the same backend.

## Narration (what agents are "thinking")

With `telemetry: narrated` on a project or card, agents emit short `thought` events: one
line on what they are about to do, and why. This is what the Office view shows in speech
bubbles and what the TRACE tab lists under a span. Narration is opt-in and written by the
agent as a summary for people. It is never prompt or response text, and it never contains
secrets or file contents.

## Viewing traces

- **Console, TRACE tab.** Pick a run. The flame chart fits the axis to the spans, and FULL
  RUN shows the whole history. Click a span for its status, duration, parent and
  narration.
- **Console, OFFICE tab.** The Godot office: an agent with an open span is at its desk
  working, a critic walks to the producer it is reviewing, and a verdict lands as a stamp.
  A sleeping run shows the usage-limit overlay with the reset time.
- **CLI.**
  ```bash
  node _trace.mjs <run-id>                    # spans and marks as JSON
  node _trace.mjs <run-id> --otlp             # OTLP/JSON on stdout
  node _trace.mjs <run-id> --push http://127.0.0.1:4318
  ```
- **HTTP.** `GET /api/runs/<id>/trace` and `GET /api/runs/<id>/trace.otlp` on the console.
- **Grafana and Tempo.** With `ALBERT_OTLP_ENDPOINT` set, the dispatcher pushes every
  finished run. OTLP needs hex ids, so trace and span ids are derived with SHA-256 from the
  run and span ids. The readable ids are kept as attributes (`albert.run_id`
  on the resource, `albert.span_id` on each span).

## Auditing one agent

The AUDIT view answers, for a single agent: who is it, what is it told, which skills does it
load, where has it worked, what was it asked to do, what did it ask of others, and what did
it report back. Everything comes from files already on disk; nothing new is recorded.

**Open it** from any of three places:

- **OPS > AUDIT** in the console rail, then pick the agent.
- The **AUDIT** button on an agent's Fleet card.
- The **AUDIT <agent>** button under a span in the TRACE view, which opens the audit
  narrowed to that run.

Filter by **customer**, **project**, **run** and **period** (7, 30, 90 days or all). **EXPORT
MARKDOWN** and **EXPORT JSON** download the same audit for a ticket or an audit trail.

**What it shows**

| Section | Source |
| --- | --- |
| Identity: description, model, tools, other front-matter, file, SHA-256 | `agents/<name>.md`; for Amalia, `skills/albert/SKILL.md` |
| System prompt (SHOW SYSTEM PROMPT) | the body of that file, as the agent loads it |
| Skills | the `skills:` it declares, each with its file, hash and description |
| Executor | the SHA-256 of `workflows/chunk-exec.js`, whose templates wrap every brief |
| Where it works | runs, grouped by customer and project (`card.json`, else the board card that lists the run, else the project folder), with the project memory each run received (entry ids, tokens and the hash of the block) |
| What was asked of it | each span the agent ran, who opened the parent span (Amalia, another agent, or the dispatcher for Amalia's own wakes), the task brief from `tasks.json` (description, role, model, chunk, depends on, verify commands, expect, gates), the outcome and duration |
| What it asked of others | spans opened under its spans, and its `*.dispatched`, `*.requested` and `chat.msg` events |
| What it reported | its other events addressed to someone, with PASS and FAIL counted; its narration and tool counts |
| Claude Code sessions | ad-hoc sessions in which it was dispatched as a subagent type |

The hashes let you prove which version of a prompt and executor an agent ran with: compare
the SHA-256 in an exported audit with `git log -p` on the file.

**What it does not show, on purpose.** The exact prompt text sent to a subagent and its reply
live only in Claude Code's transcripts, and the console's privacy contract
(`console/lib/transcript-adapter.mjs`) never lets that text out. A request is rebuilt instead
from the task brief the executor turned into the prompt, plus the executor's hash. Tool
counts need `telemetry: verbose` and narration needs `narrated` on the project.

**CLI and HTTP**

```bash
node _audit.mjs loop-worker                         # Markdown report
node _audit.mjs loop-worker --customer acme --days 30 --json
node _audit.mjs albert --run run-5a61f0
```

`GET /api/audit/agents` lists the names; `GET /api/agents/<name>/audit` returns the JSON
(query `run`, `days`, `customer`, `project`), and `.../audit.md` or `.../audit.json`
download it.

