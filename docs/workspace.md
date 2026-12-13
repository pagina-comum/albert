# Workspace: customers, projects, roles, boards and recurring work

Albert 1.x ran one goal at a time from a Claude Code session. Albert 2.0 adds a workspace
above the run store. Work is organized as **customer, project, roles and board**, and a
**dispatcher** turns cards into runs without anyone at the keyboard. The run store, the
`/albert` skill and its critics are unchanged. A card simply becomes a run's `goal.md`.

The model borrows from open.bot (bots with job descriptions and separate grants, routines,
goals with success criteria, a "needs you" task list), from Paperclip (an execution lock per
issue) and from Hermes (heartbeat reclaim of dead workers).

## Quick start: from nothing to an assigned backlog

Three ways to set up a customer and a project. They write the same files, so mix them freely.

1. **Console (BOARD tab).** Click **+ CUSTOMER**: id, name, time zone, allowed hours, days and
   a weekly token budget. Then click **+** next to the customer: pick the project's folder
   from your projects folder, give it an id, a base branch, the agents it may use, and a
   model cap. Needs `--allow-board-writes` (on in Docker) and, for projects, the projects
   folder visible to the console (`ALBERT_PROJECTS_DIR`; Docker mounts it read-only).
2. **Chat.** Write to the Project Manager: "@pm set up a customer Acme, Lisbon time, weekdays
   8 to 8, 20M tokens a week, with a project shop in the shop folder, workers and designers
   only". It echoes the details back and creates them once you confirm.
3. **CLI.** `node _workspace.mjs customer add ...` and `project add ...`, below. The only
   option for a project folder outside the projects folder.

Then fill the board. Pick the **Product team** profile in Albert Chat (or start a message
with `@team`) and say what you want:

> We need a checkout: shoppers save a cart, pay by card on one page, and get an email.
> Also compare two fraud-check providers. Start the work.

- The **Product Owner** (`loop-product-owner`) reads the board, writes 3 to 8 small cards
  with goals, acceptance criteria and priorities, and puts them in BACKLOG. It never assigns
  or starts anything.
- The **Project Manager** (`loop-project-manager`) sees the PO's reply, gives each card a
  role from the project's `allowed_roles` and a model tier within `model_cap`, and sets
  dependencies (the API before the page that calls it). Because you said "start", it moves
  the cards to READY. Without that word, it stops and asks.
- The **dispatcher** launches READY cards one at a time per the project's WIP limit, inside
  the customer's allowed hours, lowest priority number first, and never before a card's
  dependencies are DONE. Each card becomes an `/albert` run with the card's role as the
  planner's `preferred_role`.

![Adding a project: folder, id, base branch, the agents it may use and a model cap](../previews/setup-project.png)

![The board after the product team planned it: assigned cards, dependencies, the PM's notes](../previews/kanban-planned.png)

`@po` or `@pm` addresses one of them alone in any profile, and `@albert` the concierge. You
can do the PM's part by hand too: click a card in BACKLOG, READY or BLOCKED to set its role,
model, priority and what it runs after. In the Office view the two sit in the PRODUCT TEAM
corner; their changes show as speech bubbles, and every assignment sends a packet to that
agent's desk.

![The product team in the world: the PO's backlog and the PM's assignments as speech bubbles](../previews/world-product-team.png)

## Layout

```
<workspace>/                              ~/.claude/albert-workspace (ALBERT_WORKSPACE_ROOT)
  workspace.json                          customers and projects index
  customers/<customer>/
    customer.json                         name, timezone, allowed_hours, week_token_budget, conventions
    memory.json                           what the team remembers for every project of this customer
    projects/<project>/
      memory.json                         what the team remembers about this project
      roles.json                          which roles and models this project may use
      board.json                          the cards
      schedules.json                      recurring cards and event triggers
      wiki.json                           the wiki pages the documenter has published, by slug,
                                          and the playbook pages
      playbooks.json                      saved card templates (PB-<n>), proposed or kept
      wiki/<slug>.md                      the last published text of each page
  models.json                             Ollama settings and which background job runs where
  looks.json                              per-agent look overrides (body, eyes, accessory, color)
  backgrounds/                            floor images: png, jpg, jpeg or webp
```

Everything is JSON, written atomically under a file lock, so the console, the chat, the CLI
and the dispatcher can all edit it at once.

## Customers

```bash
node _workspace.mjs customer add acme --name "Acme Corp" --timezone Europe/Lisbon \
     --allowed-hours 08:00-20:00 --days 1-5 --week-tokens 20000000 \
     --conventions "Branch off develop. Conventional commits."
```

- `allowed_hours` and `days`: the dispatcher launches new runs for this customer only inside
  this window, in the customer's time zone. Runs already in flight keep going.
- `week_token_budget`: once the customer's runs have spent this many tokens in the current
  ISO week, READY cards wait with the ask "weekly token budget reached".
- `conventions`: copied into every goal.md for this customer's runs.

In the console, **CONFIG > Customers** does the same with a form, and edits any of it later.

## Projects and roles

```bash
node _workspace.mjs project add acme shop --path shop --base-branch develop
node _workspace.mjs roles set acme shop --json '{"allowed_roles":["worker","devops"],"model_cap":"sonnet","extra_gates":["security-reviewer"],"wip":{"in_progress":2}}'
```

`--path` is absolute, or relative to the projects folder (`ALBERT_PROJECTS_DIR`, `/projects`
in Docker). `roles.json` is the project's job description for the agent roster. As in
open.bot, a role grants nothing by itself; these fields do:

| Field | Effect |
|---|---|
| `allowed_roles` | Producer roles the planner may assign (`worker`, `designer`, `data-scientist`, `researcher`, `devops`, `documenter`). A task for any other role is blocked with a warning. |
| `model_cap` | Highest tier any task may use. The escalation ladder (haiku, sonnet, opus) stops here. |
| `extra_gates` | Critics added to every task, on top of the ones the task type implies. |
| `tool_denylist` | Tools the run's agents must not use. |
| `relax_for_schedule` | By default, scheduled and event-triggered runs never merge and never deploy, whatever the card says. Set this to `true` to let them. |
| `telemetry` | `summaries` (default), `narrated` (agents emit short thought lines for the console and the Office view), `verbose` (adds tool events). |
| `wip.in_progress` | How many of this project's cards may run at once. |
| `budget` | Per-run caps written into goal.md: iterations, tokens, wall hours. |

## Goals, rules and delivery

Standing direction every card follows, set once per customer (for all its projects) and per
project (adding to the customer's). Open **CONFIG > GOALS & RULES**, or use the command line.

- **Goals** say what the work is for, each with an optional target ("One-page checkout live",
  target "by 31 March"). The Product Owner plans toward them and every run reads them.
- **Rules** say how the work must be done ("Conventional commits", "No new runtime
  dependencies without a note"). They are hard constraints: a diff that breaks one fails
  review. Tick **check on every task** to give a rule its own review on every task (one extra
  review per task, so use it for the rules that matter most).
- **Delivery** says where code goes:

| Setting | Effect |
|---|---|
| Base branch | The pull request target. A project's own base branch (CONFIG > Projects) wins; otherwise the customer's. |
| Pull requests only | Default yes: code reaches the base branch only through a pull request, so the base branch is protected. |
| Other protected branches | Branches runs may never push to, for example `main`. |
| Who merges | `card` (default: each card decides, and cards leave the pull request open), `human` (the run never merges, whatever the card says), `auto_on_signoff` (merge when code review and QA sign off). Scheduled and event runs still never merge unless the project sets `relax_for_schedule`. |

**Example: all code is pull requested to development, and people merge.** On the customer (or
the project): base branch `development`, pull requests only yes, who merges "people merge",
protected `main`. Or:

```bash
node _workspace.mjs goals set acme --base-branch development --merge human --protect main \
  --rule "Conventional commits" --check-rule "No new runtime dependencies without a note"
node _workspace.mjs goals set acme store --goal "One-page checkout live"
node _workspace.mjs goals get acme store --effective     # what every run of acme/store gets
node _workspace.mjs card goal acme store C-1             # the goal.md a card would run with
```

**How it is enforced.** Every run's goal.md gets `base_branch`, `require_pr`,
`protected_branches`, the merge policy, a `## Goals` and a `## Rules` section, and checked
rules as `extra_gates`; the orchestrator opens every pull request with `--base <base_branch>`
and hands the rules to every producer and reviewer. For runs the dispatcher starts, the
delivery rules are also enforced mechanically (`harness/runtime/_guard.mjs`):

- a git **pre-push hook** refuses any push to a protected branch. It is installed only for
  that run's process (through `GIT_CONFIG_*` variables pointing `core.hooksPath` at a folder in
  the run store); the project's repository is not changed, and its own hooks (husky and the
  like) still run, because every hook in that folder calls the project's hook of the same name;
- Claude Code's `--disallowedTools` refuses `git push` to those branches and, when people
  merge, `gh pr merge`.

A merge made on GitHub's side cannot be stopped from the runner, so also turn on **branch
protection** for the base branch on GitHub (require a pull request and a review). Runs you
start yourself with `/albert` in your own Claude Code session follow the same goal.md, but
without the hook.

Files: `customers/<c>/goals.json` and `customers/<c>/projects/<p>/goals.json`.

## Project memory

Every run used to start from nothing and rediscover how the project is built and tested. Project
memory is what the team has learned, kept in Amalia's workspace (never in your repository) and
handed to every run of the project.

- **Entries.** Short facts of six kinds: `architecture`, `convention`, `decision`, `pitfall`,
  `command` and `glossary`. Each keeps where it came from (`you`, a run, the Product Owner),
  its evidence and card, whether it is pinned, and how often runs used it. A customer's
  entries apply to all of its projects and are marked "customer-wide" in the run.
- **What a run gets.** A "Project memory" section in its goal.md: the customer's and the
  project's active entries, pinned first, then the most used, cut to the project's budget
  (2000 tokens by default, 200 to 20000). The run records which entries it got and a hash of
  the block (`card.json` and a `memory.used` event), so the AUDIT view shows what each run
  knew. The Product Owner also reads the memory, so it does not ask you what is known.
- **The curator.** After a card is done, a small read-only model (Haiku) reads the card, its
  task list and the summaries of its checks, verdicts and failures, and proposes at most three
  entries. They wait for you as `proposed` unless the project auto-accepts their kind. It
  costs one cheap call per finished card, never looks at history from before it was turned
  on, and honours the same stops as runs: a paused dispatcher, a usage limit, a paused or
  over-budget project. `ALBERT_MEMORY_CURATOR=off` turns it off; `ALBERT_CURATOR_MODEL`
  picks the model.
- **Review.** HOME lists MEMORY TO REVIEW with KEEP, EDIT and DROP. CONFIG > MEMORY shows every
  customer's and project's entries with filters by kind and status, PIN, EDIT, RETIRE,
  RESTORE and FORGET, the budget and auto-accept settings, and WHAT A RUN GETS (the exact
  block, its tokens and what was left out). Entries no run used for 90 days are marked stale.
- **No secrets.** Anything that looks like a token, key, password or a URL with credentials is
  refused, whoever writes it, the curator included. Nothing stores or prints the value; only
  the kind and line are reported (`node _secrets.mjs <file>` runs the same scan).

```bash
node _workspace.mjs memory add acme store --kind command --text "Run the tests with npm test -- --runInBand" --pin
node _workspace.mjs memory add acme --kind convention --text "Conventional commits on every project"   # customer-wide
node _workspace.mjs memory list acme store --status proposed
node _workspace.mjs memory keep acme store M-4 --text "Use Postgres 16 for orders"
node _workspace.mjs memory drop acme store M-5
node _workspace.mjs memory preview acme store            # exactly what the next run gets
node _workspace.mjs memory settings acme store --budget-tokens 3000 --auto-accept command,glossary
```

In the OFFICE, the lounge bookshelf is the team's memory: one book per entry, coloured by
kind, a plaque with the count, and a glowing book for each proposal waiting for you. When
the curator proposes something, a light bulb appears over the Product Owner and a book flies
to the shelf; when a run starts, a book flies from the shelf to the planner.

## Planning a card

```bash
node _workspace.mjs card update acme shop C-2 --json '{"role":"designer","model":"sonnet","priority":2,"depends_on":["C-1"]}' --note "needs the API" --by project-manager
node _workspace.mjs project brief acme shop      # limits, role policy and every card, in one read
```

Only planning fields change after a card exists: `title`, `goal`, `success_criteria`,
`role`, `model`, `priority`, `labels` and `depends_on`. Merge and deploy policy are set when
the card is created and are never a planner's to loosen. Planning is allowed while the card
is in BACKLOG, READY or BLOCKED; once a run owns it, the goal.md it was launched with is the
contract. A role outside the project's `allowed_roles` is refused, and so is a dependency
that names a missing card or would make a loop. Every change lands in the card's history
with who made it (`user`, `console`, `chat`, `product-owner`, `project-manager`), and the
board shows the latest one on the card.

## The board

Columns: `backlog`, `ready`, `in_progress`, `review`, `needs_you`, `done`, `blocked`.

- **People** (console, chat, CLI) create cards in `backlog`, `ready` or `blocked`, and move
  them among those three columns. Reopening a `done` card means moving it to `ready` with a
  note. The note is appended to the goal as what is still missing.
- **The dispatcher** owns everything else. It moves a card to `in_progress` when it
  launches the run and to `review` when the run opens a PR. It moves the card to
  `needs_you`, with the run's one-line **ask**, when the run hits a checkpoint, needs deploy
  approval or is stuck. Otherwise the card ends in `done` or `blocked`.

```bash
node _workspace.mjs card add acme shop --title "Add a health endpoint" \
     --goal "GET /health returns 200 with build info" --criteria "curl returns 200; test covers it" \
     --priority 2 --role worker --model sonnet --merge-policy none --column ready
```

A card carries `success_criteria`, `priority` (1 is highest), an optional `role` and
`model` hint for the planner, a `policy` (merge, deploy, stop_after), `telemetry`, and
`initiator` (`human`, `schedule` or `event`). The dispatcher picks the READY card with the
best priority, then the oldest.

## The dispatcher

```bash
node _dispatch.mjs run          # long-running loop (the Docker runner runs this)
node _dispatch.mjs once         # one tick, then waits for any run it launched and mirrors it back
node _dispatch.mjs status       # its state file
node _dispatch.mjs resume <run> # resume a run paused at a checkpoint
```

Every tick (60 s), for every project, it does the following:

1. **Materializes schedules.** Each due cron creates a fresh READY card (`S-1@202612110730`).
2. **Mirrors runs onto cards.** It reads each card's run `progress.json` and moves the card
   to the matching column.
3. **Drives running runs.** Each wake is one headless `claude -p "/albert --resume <run>"`.
   A run is never woken twice at once. A wake that crashes is retried. After
   `ALBERT_MAX_CRASHES` crashes the card goes to `blocked`.
4. **Launches READY cards.** This only happens within the customer's hours, under the
   project's WIP limit, under `ALBERT_MAX_PARALLEL`, and inside the weekly budget. Before
   launching, it writes `active_run_id` onto the card. That is the execution lock, so a
   second dispatcher or a double tick cannot start the same card twice.
5. **Reclaims dead runs.** A run marked running with no wake process and no event for
   `ALBERT_HEARTBEAT_MINUTES` is woken again, or blocked if it keeps dying.

**Usage limits.** When a wake reports a usage limit, the dispatcher parses the reset time.
It parses relative to the event's own timestamp, not the wall clock. It marks the run
`sleeping` and launches nothing new until the window resets, then resumes the same chunk.
Tasks deferred by the limit do not count as failed attempts. A sleeping run is never
reported as stuck.

## Recurring cards

```bash
node _workspace.mjs schedule add acme shop --cron "30 7 * * 1-5" \
     --title "Morning dependency audit" --goal "Run the audit, open a PR for safe bumps"
node _workspace.mjs schedule pause acme shop S-1
node _workspace.mjs schedule resume acme shop S-1
```

Guardrails, in `schedules.json`:

- `min_interval_minutes` (default 60): no schedule may fire more often than this.
- `max_enabled` (default 10): enabled schedules per project.
- `auto_pause_after_failures` (default 3): consecutive failed firings pause the schedule. A
  `needs_you` card then explains how to resume it.
- A schedule never stacks. If the previous firing's card is still open, the next firing is
  skipped.

## Event triggers

```bash
# Webhook: POST /hook/acme/shop/T-1 with header X-Albert-Secret
node _workspace.mjs trigger add acme shop --kind webhook --title "CI failed" --goal "Fix the failing test"

# GitHub polling with gh (no inbound port)
node _workspace.mjs trigger add acme shop --kind github --repository acme/shop \
     --events pull_request.opened --title "Review new PR" --goal "Review the PR for security issues"
```

The webhook secret is printed once and stored only as a SHA-256 hash. The server listens on
loopback (`ALBERT_HOOK_HOST`, `ALBERT_HOOK_PORT`, default `127.0.0.1:4402`) and compares
secrets in constant time. The request body becomes part of the card's goal inside an
`<event>` fence that the orchestrator treats as untrusted data.

## Looks and floors

Agents look the same in every project: one `looks.json` per workspace, holding only what you
changed. A missing or invalid entry falls back to the agent's built-in default.

```bash
node _workspace.mjs look get loop-worker
node _workspace.mjs look set loop-worker --body round --eyes happy --accessory headset --color coral
node _workspace.mjs look reset loop-worker
```

Floors (backgrounds) belong to a customer or a project. A project's floor beats its
customer's, which beats the default grid. That lets each customer have a house style and a
project stand out when it needs to.

```bash
node _workspace.mjs customer background acme --preset office --tint "#f5b300"
cp skyline.png ~/.claude/albert-workspace/backgrounds/
node _workspace.mjs project background acme shop --preset plain --image skyline.png
node _workspace.mjs project background acme shop --clear      # back to the customer's floor
```

Presets: grid, office, blueprint, night, garden, dots, plain. `--tint` takes a palette name
(amber, cyan, violet, green, coral, rose, sky, lime, slate, gold) or `#rrggbb`. Images must
sit directly in `backgrounds/` with a plain name; the console serves them with `nosniff` and a
sandbox policy, and refuses any other path. The floor shows behind the project's board in
the console and under the office in the world.

## GitHub and ClickUp

A project can pull work from a GitHub repository, a ClickUp list, or both. Only items with
the chosen label (GitHub) or tag (ClickUp) are imported, so you decide what Albert sees.

```bash
node _workspace.mjs integration set acme shop github --repository acme/shop --labels albert --enabled true --close_on_done true
node _workspace.mjs integration set acme shop clickup --list_id 901234567 --tags albert --enabled true --done_status complete
node _workspace.mjs integration get acme shop
node _workspace.mjs integration sync acme shop          # ask the dispatcher to sync on its next tick
node _integrations.mjs sync acme shop                   # or sync now, from the shell
```

- **Tokens** come only from the environment: `GH_TOKEN` (or `GITHUB_TOKEN`) and
  `CLICKUP_TOKEN`, set in `.env` for Docker. The workspace stores no secrets; `integration
  set` refuses a token field. Without a GitHub token, public repositories still import but
  nothing is posted back.
- **Import.** Each new labeled issue or tagged task becomes a BACKLOG card (`GH-<number>` or
  `CU-<id>`) with initiator `event`, so the scheduled-run policy applies. Pull requests are
  skipped. The title and body sit inside an `<external>` fence that the agents treat as
  untrusted data. ClickUp priorities map to card priorities.
- **Write-back.** One comment each when the card starts, when it needs you (with the ask),
  and when it is done. On done, `--close_on_done true` closes the GitHub issue and
  `--done_status` sets the ClickUp status.
- **When.** The dispatcher syncs each connected project every `ALBERT_SYNC_SECONDS` (300 by
  default), and at once after SYNC NOW in the console or `integration sync`. The last
  result or error shows on the board.
- `ALBERT_GITHUB_API` and `ALBERT_CLICKUP_API` point at another API base (GitHub Enterprise,
  or a mock in tests).

![The board's integration panel, with two GitHub issues imported into BACKLOG](../previews/board-integrations-light.png)

## Documentation and the wiki

The **documenter** writes documentation for the people who use the product, not for
developers: screen walkthroughs with screenshots, feature guides, FAQs, release notes and
process analysis. Its pages are published to the project's ClickUp Doc when the card is done.
It works only when you ask: add a card for the documenter role (on the board, in the chat,
by email, or in the office chat with `@documenter`), say what to cover and for whom.

| Page kind | What it is |
| --- | --- |
| `walkthrough` | A user journey step by step, with screenshots taken from the running app. |
| `feature` | One feature: what it does, who uses it, how, and its limits. |
| `faq` | The questions users ask about a feature, with short answers. |
| `release-notes` | What changed for users, in business language, from done cards and merged pull requests. |
| `process` | A business process or data flow: actors, steps, rules and edge cases, with a diagram. |

On the board, choosing the documenter role in NEW CARD shows these kinds as checkboxes; the
kinds you tick go into the card's goal and labels.

**Setup.** Create a Doc in ClickUp for the project and note its workspace id and Doc id
(both are in the Doc's link: `app.clickup.com/<workspace id>/v/dc/<doc id>/...`). Then in
CONFIG > Integrations > Wiki, or:

```bash
node _workspace.mjs integration set acme store wiki --enabled true --workspace_id 9012345 --doc_id 8cnq4-1180
# optional: --parent_page_id ID   put everything under an existing page
# optional: --assets_task_id ID   a ClickUp task that holds the screenshots (see below)
```

The token is `CLICKUP_TOKEN` in `.env`, the same one the board integration uses; the
workspace never stores it.

**What happens on a run.** The documenter reads the code, the cards and the acceptance
criteria, drives the running app in a browser when there is one, and writes its pages into
the run folder (`docs/manifest.json`, `docs/<slug>.md`, `docs/img/`). It never changes the
repository and never calls ClickUp itself. A check (`node _wiki.mjs check <run-id>`) is the
task's verify step: it refuses unsafe paths, missing images, pages over 200 KB, images over
5 MB, and anything that looks like a secret.

**Publishing.** When the card is done, the runner publishes on its next tick:

- one section page per kind (Walkthroughs, Feature guides, FAQ, Release notes, Process
  analysis), created once and reused;
- each page is created under its section, or **updated in place** when a page with the same
  slug was published before; a page deleted in ClickUp is created again;
- pages go live straight away, as you chose; the previous text stays in ClickUp's page
  history, and the last published text is kept in `wiki/<slug>.md` for the next run;
- the card gets a "Published to the wiki" note with a link per page (shown as WIKI links on
  the board), and the run records a `docs.published` event for the trace and the audit.

**Screenshots.** ClickUp Docs take images by link, so the runner uploads each screenshot as an
attachment to the task named in `assets_task_id` (a task you create once, for example "Wiki
images") and puts its link in the page. Unchanged images are not uploaded again. Without that
task, a screenshot is replaced by a short "Screenshot: ... (not uploaded)" line.

**When publishing fails** (wrong ids, token missing, ClickUp down), the runner tries again 10
minutes later, three times in all, then stops, adds a note to the card, shows it on HOME and
emails you if notifications are on. Fix the settings and press PUBLISH AGAIN in CONFIG >
Integrations > Wiki, or run `node _wiki.mjs publish-run acme store C-5`.

```bash
node _wiki.mjs pages acme store            # what is published, with links
node _wiki.mjs publish [acme store]        # publish whatever is due now
```

`ALBERT_CLICKUP_API` points the publisher at another API base, such as a mock in tests.

## Local models (Ollama)

Amalia's small background jobs can run on a model on your own machine through
[Ollama](https://ollama.com): they cost nothing and their text stays on your network. Code
work in runs always uses Claude; only these jobs can move:

| Job | What it does | Default route |
|---|---|---|
| `curator` | proposes what the team should remember after a card is done | local |
| `playbooks` | drafts a playbook from requests that keep coming back | local |
| `product-owner` | answers your messages to the Product Owner | Claude |

The Product Owner stays on Claude by default because it reads the project's code; a local
model only sees the text it is given.

**Setup.** Install Ollama and pull a model (`ollama pull qwen2.5:7b-instruct`; any instruct
model that answers in JSON works). Then open CONFIG > MODELS, tick "Use Ollama", set the
address and press TEST CONNECTION, which lists the installed models. Pick a route and a
model per job and press SAVE ROUTING. Nothing moves to Ollama until it is turned on.

- **Address.** Only this machine or your local network is accepted: `localhost`, a private
  IP, `*.local`, a Docker service name or `host.docker.internal`. Public addresses are
  refused, so prompts with project details never leave your network.
- **Docker.** The runner reaches Ollama on your host at `http://host.docker.internal:11434`
  (the default, `ALBERT_OLLAMA_URL` in `.env`). To run Ollama in Compose instead, start the
  `ollama` profile (`docker compose --profile ollama up -d`), set `ALBERT_OLLAMA_URL=
  http://ollama:11434`, and pull a model with `docker compose exec ollama ollama pull
  qwen2.5:7b-instruct`. Ollama in Docker Desktop runs on the CPU unless your setup passes
  a GPU through.
- **When Ollama is down.** The job uses Claude for that call (default) or waits until Ollama
  answers ("When Ollama cannot be reached": wait). Ollama is not asked again for five
  minutes after a failed call. A model that is not installed is reported as an error with
  the `ollama pull` command to fix it.
- **Usage.** Every background call, local or Claude, is one line in
  `<store>/_jobs-usage.jsonl`. CONFIG > MODELS and the COSTS report show calls and tokens
  per job, what Claude calls cost, and what the local calls would have cost on Haiku.

CLI: `node _llm.mjs status [--check]` and `node _llm.mjs test [job]`.

## Playbooks

A playbook is a request you make again and again, saved as a card template with
`{{values}}` to fill in: "Size guide for {{category}}". Running one adds a card that goes
through the same planning, critics, goals and rules as any other card; the card shows a
PB chip and its goal ends with the playbook it came from.

- **Self-written.** After a card is done, the dispatcher looks at the project's done cards
  of the last 90 days. When three or more for the same role ask for the same kind of work,
  the playbook drafter (a local model or Claude Haiku, see "Local models") writes a
  proposal: name, card title, goal, success criteria and the values that change between
  runs. It waits on HOME ("Playbooks to review") and in CONFIG > PLAYBOOKS: KEEP, EDIT, or
  DISMISS. Nothing runs until you keep it, and a dismissed playbook is not proposed again.
  If the model's answer is unusable, a plain draft built from the cards is proposed
  instead. Turn the drafter off with `ALBERT_PLAYBOOK_DRAFTER=off`.
- **Starters.** Three ready-made playbooks to adopt per project: Hunt flaky tests, Raise
  test coverage and Security sweep. Their schedules start off.
- **Your own.** + NEW PLAYBOOK in CONFIG > PLAYBOOKS: name, role, model, title, goal,
  success criteria, labels and up to ten values (a label, a default, required or not).
  Every `{{value}}` used must be declared, and text or values that look like a secret are
  refused.
- **Running.** RUN in CONFIG > PLAYBOOKS (ADD TO BACKLOG or START NOW), "run a playbook" on
  the board, the Project Manager in the chat (`list_playbooks`, `run_playbook`), or
  `node _playbooks.mjs run <customer> <project> PB-1 --var-category hats`. The chat can
  run active playbooks but never create, keep or edit one.
- **Scheduled.** Tick "Run on a schedule" and give a cron expression. The schedule lives in
  `schedules.json` as `P-<n>`, uses the default values, follows the project's schedule
  limits, and is switched off while the playbook is archived or not yet kept.
- **Saved in ClickUp.** When the project's wiki is on (CONFIG > Integrations > Wiki), every
  active playbook gets a page under a "Playbooks" section of the project's ClickUp Doc,
  and the section page lists them all plus the table of which background job runs on
  which model. Pages are updated in place when a playbook or the routing changes; archived
  playbooks keep their page, marked archived; proposals stay private until kept. Failures
  are retried every ten minutes, three times, then shown with PUBLISH AGAIN.

CLI: `node _playbooks.mjs scan | once | list | show | starter | keep | dismiss | archive |
restore | run | schedule` (run it without arguments for the details) and
`node _wiki.mjs playbooks <customer> <project>` to publish now.

## Costs and spend controls

`_costs.mjs` turns the tokens each run reports into money, by model tier. Runs belong to the
customer and project of the card that launched them; runs started by hand show as
unassigned.

```bash
node _costs.mjs report --days 30                                     # JSON report
node _workspace.mjs spend set acme --week-cost 40                    # customer: $40 a week
node _workspace.mjs spend set acme shop --week-tokens 9000000 --week-cost 12
node _workspace.mjs spend set acme shop --pause "waiting on the design review"
node _workspace.mjs spend set acme shop --resume
```

- **Budgets.** A customer has a weekly dollar budget; a project has a weekly token budget, a
  weekly dollar budget, or both. Weeks start on Monday (UTC).
- **Enforcement.** Before launching a card the dispatcher checks, in order: customer paused,
  project paused, customer over budget, project over its token budget, project over its
  dollar budget. A blocked card stays in READY with the reason as its ask, and launches on
  its own once the week rolls over or you raise the budget or resume.
- **Prices.** The defaults are per million tokens for input, output, cache writes and
  cache reads, per tier (haiku, sonnet, opus). When a run reports only a total, a blend of
  20% input, 10% cache writes, 55% cache reads and 15% output is assumed. Override any value
  in `pricing.json` at the workspace root:

```json
{ "tiers": { "opus": { "input": 4, "output": 20 } }, "default_tier": "sonnet" }
```

The figures are API-equivalent estimates. On a subscription you are not billed per token, but
the numbers still show which customer and project use the most.

![The COSTS view: spend tiles, daily spend by customer, budgets and controls, tiers and the most expensive runs](../previews/costs-light.png)

## Home, instructions and email

The console's **HOME** tab is the overview: what needs you, who is working, every customer
and project, spend, what starts next and what needs attention. `node _home.mjs` prints the
same overview as JSON.

### Instructions

An instruction is something you tell Albert to do. It is recorded in `instructions.json`
at the workspace root, whatever its source, so HOME shows them all in one list.

| Action | What it does |
|---|---|
| `backlog` | Adds a card to BACKLOG: the first line is the title, the whole text the goal. |
| `ready` | The same, straight into READY, so the dispatcher starts it at the next tick. |
| `answer` | Answers a card that needs you. The answer is added to the card's notes and delivered to its run, which resumes. |
| `steer` | Sends a note to a running card's run, read at its next wake. |
| `po` | A message to the Product Owner. The runner answers it (below): backlog cards, or a todo for you with its questions. `--mode questions` asks it to ask you first. |

```bash
node _instruct.mjs add acme shop --text "Add a size guide to product pages" --action backlog
node _instruct.mjs add acme shop --card C-7 --action answer --text "Use the blue variant"
node _instruct.mjs list
node _instruct.mjs accept I-20261211-ab12 --customer acme --project shop
node _instruct.mjs reject I-20261211-ab12 --reason "not now"
```

The console never writes the run store. Answers and steers for a running card are queued
on the instruction, and the runner's dispatcher delivers them through `_inbox.mjs` at its
next tick (and resumes a run waiting at a checkpoint).

### Talking to the Product Owner, and its todos for you

Write to the Product Owner from Home ("ask the Product Owner to plan it"), the office's team
chat (the PRODUCT OWNER target, or `@po`), an email, the command line or Amalia Chat (`@po`).
It reads the board and the project's code (read only), then either writes backlog cards or,
when the request is too vague to plan or you asked it to ("Ask me questions first" on Home,
ASK ME FIRST in the office), gives you a **todo**: a card in NEEDS YOU with

- its **orientation**: what it would build, in what order and why, so you can just say go;
- its **questions** (at most 8), each with why it matters, options and its suggested answer.

Answer it wherever you are: Home and the board show a form (pick an option or type, then
SEND ANSWERS; GO WITH YOUR SUGGESTIONS for the rest; or DISMISS). In the office, ANSWER C-n
answers one question per message (the hint shows the next one) and "go with your
suggestions" finishes it. By email, reply with numbered answers ("1. ... 2. ..."). In the
chat, just answer. When no question is left open the todo moves to DONE and your answers go
back to the Product Owner, which then writes the backlog. A todo has no role and no run: the
dispatcher never starts it, and nobody can move it to READY.

```bash
node _instruct.mjs add acme shop --action po --mode questions --text "Let shoppers save carts"
node _workspace.mjs card answer acme shop C-9 --text "1. signed-in only"
node _workspace.mjs card answer acme shop C-9 --json '{}' --finish true   # its suggestions
node _workspace.mjs card dismiss acme shop C-9 --note "not this quarter"
node _product.mjs prompt <instruction-id>                               # what it is sent
```

The runner answers one message at a time with a headless `claude -p` (`_product.mjs`): the
Product Owner's own prompt, the board and your message, read-only tools (Read, Grep, Glob)
and a JSON reply the runner checks before it touches the board, so a pasted issue cannot
talk it into assigning, releasing or starting anything. It uses `ALBERT_PO_MODEL` (default
`sonnet`). A message waits, saying why on Home and in the office, while the runner has no
Claude credentials, a usage limit is on, or the customer or project is paused or over its
weekly budget. Allowed hours do not apply, because you asked. A malformed reply is retried
once, then the message is marked failed with the reason.

### Email notifications

The runner sends email; the console only stores the settings. With Gmail, set
`ALBERT_GMAIL_ADDRESS` and `ALBERT_GMAIL_APP_PASSWORD` in `.env` (step by step in
`docs/docker.md`, section 7); any other provider takes the `ALBERT_SMTP_*` and
`ALBERT_IMAP_*` variables. Then on HOME open **EMAIL SETTINGS**: turn email on, name the
recipients (the Gmail address itself by default), choose the events and the digest hour, and
press **SEND TEST EMAIL**. Or:

```bash
node _notify.mjs settings --email on --to you@example.com --digest-hour 8 --timezone Europe/Lisbon
node _notify.mjs send-test-now      # in the runner: sends at once and prints the result
node _notify.mjs settings --inbound on --new-mail direct   # tagged mail becomes a card at once
```

| Event | When |
|---|---|
| `needs_you` | A card moves to NEEDS YOU, or its question changes. Replyable. |
| `card_done` | The dispatcher moves a card to DONE. |
| `card_blocked` | The dispatcher moves a card to BLOCKED. Replyable. |
| `pr_opened` | A run opened a pull request (to the project's base branch). |
| `agent_fail` | An agent reported a failure: a FAIL verdict from a critic or gate, or a task that ended failed (off by default; runs retry and escalate on their own). |
| `sleeping` | A run sleeps on a usage limit (off by default). |
| `budget` | A card waits because a customer or project budget is reached (once a week). |
| `sync_error` | A GitHub or ClickUp sync fails. |
| `instruction` | An emailed instruction is waiting for your approval. |
| `digest` | Once a day at the digest hour: counts, what needs you, spend. |

**Which projects and which agents.** By default every project emails you. In CONFIG > Email,
tick projects under ONLY THESE PROJECTS to hear about just those, and list agents under ONLY
THESE AGENTS (for example `loop-qa, code-reviewer`) to get `pr_opened` and `agent_fail` only
for them. Card events (needs you, done, blocked) are not filtered by agent. The same from the
command line:

```bash
node _notify.mjs settings --email on --to you@example.com --events needs_you,card_done,pr_opened,agent_fail,digest \
  --projects acme/store --agents code-reviewer,loop-qa
node _notify.mjs settings --projects "" --agents ""     # back to every project and agent
```

Every notification also lands in the HOME feed, emailed or not, so nothing depends on mail
working. Notifications already true when email is first set up are recorded as a baseline
and not sent. Failed sends are retried three times, then shown as EMAIL FAILED with the
reason. Files: `notifications.json` (settings) and `notifications/outbox.json` (the feed).

### Instructions by email

With Gmail (or the IMAP variables) set and **inbound** turned on, the runner reads new mail
every `ALBERT_MAIL_POLL_SECONDS`. It keeps its place in the mailbox
(`notifications/inbox.json`), so it reads each message once and never mail from before
inbound was turned on. Albert's emails carry `Reply-To: you+albert@gmail.com` (or
`ALBERT_MAIL_INBOX`), and only mail sent to that address is read, so Albert can share your
own inbox:

- **A reply to a NEEDS YOU or BLOCKED email** answers that card directly. Those emails carry
  `[albert customer/project/card k=...]` in the subject; `k` is a signature made with
  `ALBERT_MAIL_SECRET` (or the generated `.mail-key`), so a forged or edited reference is
  rejected. Quoted text below your reply is dropped.
- **A new email to the +albert address** becomes an instruction. Put
  `[amalia customer/project]` in the subject to name the project, and optionally a word after
  it: `ready` (start it now), `backlog` (the default) or `po` (a message to the Product
  Owner, who plans it or replies with questions). For example
  `[amalia acme/store ready] Add a sitemap with every product page`.
  - With **A new email tagged with a project: wait on Home** (the default) it waits under
    WAITING FOR APPROVAL, where you check the project and the action, then accept or reject.
  - With **create the card at once**, a tagged email from an allowed sender whom your
    provider authenticated (SPF or DKIM pass) is applied straight away. Anything else still
    waits for you.
- **A reply to a pull request email** acts on the pull request (next section).

Only senders in **allowed senders** (or, when that is empty, the notification recipients)
are read. Mail from anyone else is recorded as rejected without its text. Mail that fails
SPF, DKIM or DMARC according to your provider's Authentication-Results, automatic replies,
and Albert's own mail (recognised by its `X-Albert-Kind` header, since with Gmail it comes
from your own address) are ignored. An emailed instruction never merges or deploys on its
own: cards it creates start as human cards under the project's normal policy.

### Pull requests by email

With the project connected to GitHub (CONFIG > Integrations) and `GH_TOKEN` in the runner,
the runner watches the pull requests its runs open (branches `harness/<run-id>...`) every
`ALBERT_PR_POLL_SECONDS` (120). It records each one on its card, so the board shows
`PR #42 CI FAIL` or `PR #42 MERGED`, and it emails:

| Event | When |
|---|---|
| `pr_opened` | A run's pull request is open and waiting for review. Replyable. |
| `ci_failed` | Checks failed on it (once per commit). Replyable. |
| `pr_merged` | It was merged. |

Reply to `pr_opened` or `ci_failed`. The first line of your reply decides what happens:

| Reply | What the runner does |
|---|---|
| `APPROVE` (or `MERGE`, `LGTM`) | Merges it with `ALBERT_MERGE_METHOD` (squash by default), but only if it is open, not a draft, without conflicts, and no check failed or is still running. Needs a sender your provider authenticated. Refused when the project merges on sign-off (the team merges then). |
| `CLOSE` | Closes it without merging. Same authentication rule. |
| `FIX` | Sends it back to the team: make the failing checks pass and resolve conflicts. |
| anything else | Review feedback. It is posted on the pull request (without your address) and handed to the team: a live run gets it in its inbox; a finished card reopens in READY, and its next run pushes to the same pull request's branch instead of opening a new one. |

Each reply shows on HOME under RECENT INSTRUCTIONS as APPROVE #42, FIX #42 and so on, with
what happened or why it was refused. A merge you approve by email is a person merging, so it
fits a project whose rule is "people merge". Branch protection on GitHub still applies.

## Driving it from the console and the chat

- **Console BOARD tab.** Customers and projects on the left, the dispatcher's status and any
  usage limit on top, seven columns, drag and drop among the human columns. The add-card
  form needs the console started with `--allow-board-writes` (the Docker console has it).
- **Chat.** In cards mode, "start a run on shop to add a health endpoint" becomes a READY
  card. The concierge also has `add_card`, `move_card`, `add_schedule`, `pause_schedule` and
  `resume_run`, and answers "what is waiting on me" from the `needs_you` cards.
- **Console HOME tab.** The overview above, INSTRUCT ALBERT, answers to cards that need you,
  emailed instructions to accept or reject, and the email settings (needs
  `--allow-board-writes`).
- **Console COSTS tab.** The report above as tiles, a daily chart, a table per customer and
  project with PAUSE, RESUME and budget fields (needs `--allow-board-writes`), the tier split
  and the most expensive runs.
- **Board integrations.** The chip above the columns connects GitHub or ClickUp, shows the
  last sync, and has SYNC NOW.
- **Console CONFIG menu.** Customers, Projects, Integrations, Email and Looks in one place:
  create and edit customers and projects (team, model cap, limits, budgets, floor), connect
  GitHub and ClickUp, and set up email. Same endpoints and checks as the command line; needs
  `--allow-board-writes`.
- **Console LOOKS tab** (under CONFIG). Every agent's look and every customer's and project's floor, edited
  in place (needs `--allow-board-writes`). Board cards and the team strip above the columns
  wear the role's look.
