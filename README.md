# Amalia (formerly Albert)

<p align="center"><img src="docs/brand/amalia-mark.svg" width="96" alt="The Amalia mark: a white swallow in flight under a gold crown, on a blue to violet tile"></p>

<p align="center">
  <a href="https://claude.com/claude-code"><img src="https://img.shields.io/badge/built%20for-Claude%20Code-D97757?logo=claude&logoColor=white" alt="Built for Claude Code"></a>
  <a href="LICENSE.md"><img src="https://img.shields.io/badge/license-PolyForm%20NC%201.0.0-blue" alt="License: PolyForm Noncommercial 1.0.0"></a>
  <a href="https://github.com/Sdraugel/albert/stargazers"><img src="https://img.shields.io/github/stars/Sdraugel/albert?logo=github&color=1f6feb" alt="Stars"></a>
  <a href="https://github.com/Sdraugel/albert/commits/main"><img src="https://img.shields.io/github/last-commit/Sdraugel/albert" alt="Last commit"></a>
  <a href="https://github.com/Sdraugel/albert/issues"><img src="https://img.shields.io/github/issues/Sdraugel/albert" alt="Open issues"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black" alt="JavaScript">
  <img src="https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/PowerShell-5391FE?logo=powershell&logoColor=white" alt="PowerShell">
  <img src="https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white" alt="HTML5">
  <img src="https://img.shields.io/badge/CSS3-1572B6?logo=css3&logoColor=white" alt="CSS3">
</p>

**Give Claude Code a goal and walk away. A roster of specialized agents plans it, splits
the work, builds it in parallel, reviews and QAs its own output, and merges when the
critics sign off, while a live high tech HUD shows you every agent as it works.**

![The Albert Console graph view: a radial arc-reactor with the orchestrator at the core and specialist agents lighting up as they run](assets/graph.png)

This repo is three cooperating pieces:

- **Albert** is a long-running autonomous harness for [Claude Code](https://claude.com/claude-code).
  You give it a goal in plain English. An orchestrator (**A.L.B.E.R.T.**, the Agentic Loop
  Broker for Execution, Reasoning & Tasking) decomposes it into tasks, assigns each to the
  cheapest model that can do it, fans them out concurrently in isolated git worktrees, runs
  independent verify / code-review / QA critics on every result, and merges the work when
  and only when those critics pass. It keeps going, iteration after iteration, until the
  goal is met or it hits a checkpoint you asked for.
- **The Albert Console** is a zero-dependency local dashboard that watches all of the
  above in real time, across every project on your machine, in a cyan-and-gold "agent OS"
  HUD.
- **Albert Chat** (optional) is a direct line to the orchestrator, right inside the console:
  a fly-up chat dock where a read-only concierge answers questions about any run in seconds,
  steering messages queue into the running orchestrator's inbox, and A.L.B.E.R.T.'s replies
  come back into the conversation. It can also launch new runs for you.

Everything runs locally. The console is read-only and binds to `127.0.0.1` only.

### New in 2.0

- **Customers, projects, roles and a Kanban board.** Organize work as customer, project,
  roles and cards. A dispatcher turns READY cards into runs with nobody at the keyboard, inside
  each customer's allowed hours and weekly token budget. See [docs/workspace.md](docs/workspace.md).
- **Recurring work and event triggers.** Cron schedules materialize a fresh card per firing
  and pause themselves after repeated failures. Webhooks and GitHub polling turn CI failures
  or new PRs into cards.
- **Sleeps through usage limits.** When a run hits a usage limit, Albert parses the reset
  time, marks the run `sleeping`, and resumes the same chunk when the window opens.
  Deferred tasks are never counted as failures.
- **Tracing.** Every run is a trace and every agent dispatch, critic and wake is a span: a
  flame chart in the console, OTLP export to Grafana Tempo. See [docs/tracing.md](docs/tracing.md).
- **Albert World.** A Godot 4 view of the run as an office. Agents sit at desks while they
  work, critics walk over to review, verdicts land as stamps, and opt-in narration shows what
  each agent is doing in a speech bubble. See [world/README.md](world/README.md).
- **Docker Desktop.** `docker compose up -d` runs the console and an always-on runner
  against your projects folder. See [docs/docker.md](docs/docker.md).
- **Linux and macOS.** `./install.sh` installs the harness, and paths are forward-slash
  everywhere.

### New in 2.1

- **Agent looks.** Every agent has its own look: one of 8 bodies, 6 eye styles, 10 things to
  wear and any color. Restyle an agent by clicking it in the world, or in the console's LOOKS
  tab; the change shows in the world and on the board at once.
- **Light theme.** A DARK/LIGHT button in the console, which the world follows live.
- **Customer and project floors.** Give a customer a house floor (grid, office, blueprint,
  night, garden, dots, plain, any tint) and let a project override it, even with an image.
  The floor sits behind the project's board and under the office in the world.
- **Board avatars.** Cards and the project's team strip wear each role's look.

### New in 2.2

- **A product team in the chat.** Tell the **Product Owner** what you want and it writes a
  prioritized backlog with acceptance criteria. The **Project Manager** assigns each card to
  an agent role and model, orders the cards with dependencies, and starts them when you say
  go. Use the Product team profile or `@po`, `@pm` and `@team`. See
  [docs/workspace.md](docs/workspace.md).
- **Set up customers and projects in the console.** + CUSTOMER and + PROJECT forms on the
  board, or ask the Project Manager in chat.
- **Plan cards by hand.** Click a card to set its role, model, priority and what it runs
  after; the dispatcher never starts a card before its dependencies are done.
- **The product team in the world.** Their desks sit by YOU, and their planning shows as
  speech bubbles and packets to the agents they assign.

### New in 2.3

- **Monsters and a soft shaded style.** Eight original monster bodies (blob, furball,
  horned, slime, octo, yeti, dino, mushroom) join the eight classic ones, with new eyes
  (big, cyclops, googly) and wears (horns, bow, flower, party hat, goggles). The new
  **soft** style shades every agent like a toy: rounded forms, light from the top left,
  glossy eyes, blush, a contact shadow and a little squash and stretch. Agents also show a
  mood: a grin on PASS, a frown on FAIL, an "o" while busy. **flat** keeps the old look.
- **GitHub and ClickUp.** Connect a project to a GitHub repository or a ClickUp list: issues
  or tasks with a chosen label or tag become BACKLOG cards, and Albert posts back when a card
  starts, needs you, and finishes (and can close the issue or set a ClickUp status). Tokens
  stay in `.env`, never in the workspace.
- **COSTS.** Tokens and money per customer and project: today, this week and this month,
  daily spend stacked by customer, budgets with warnings at 80% and 100%, pause and resume,
  the split by model tier and the most expensive runs. The dispatcher will not start a card
  whose customer or project is paused or over its weekly budget, and says why on the card.
- **OPS menu.** Trace, Comms, Sessions and Graph live under one OPS button in the rail, so
  the main views are Fleet, Board, World, Costs and Looks.

### New in 2.4

- **HOME.** A new first screen: what needs you (answer it in place), which agents are working
  and what they are doing and thinking, every customer and project with its columns and
  budget, spend today and over the last 7 days, what starts next, recurring cards, and an
  ATTENTION list (dispatcher down, usage limits, budgets, failed syncs, paused work).
- **Instructions.** Tell Albert what to do from HOME: add a backlog card, start one now, or
  steer a running card. Emails from allowed senders arrive as instructions too; they wait on
  HOME for you to accept or reject them, unless they reply to one of Albert's emails, which
  carry a signed reference and are applied directly.
- **Email notifications.** The runner emails you when a card needs you, a card finishes or is
  blocked, a run sleeps on a usage limit, a budget is reached, a sync fails, an instruction is
  waiting, plus a daily digest. Email goes through Gmail with just an address and an app
  password in `.env` (any SMTP and IMAP provider also works); who gets what is set on HOME.
  Without email set up the same notifications show in the console.

![HOME: needs you, working now, customers and projects, instructions, attention and notifications](previews/home-dark.png)

### New in 3.0-alpha: local models and playbooks

- **Local models.** The memory curator, the playbook drafter and, if you choose, the Product
  Owner can run on a model on your own machine through Ollama: free, and the text stays on
  your network. Set it up in CONFIG > MODELS; code work in runs always stays on Claude.
- **Playbooks.** Requests you make again and again become reusable card templates. The team
  drafts one after three similar cards and it waits for you to keep it; three starters
  (flaky tests, coverage, security sweep) and your own can run with one click, from the
  chat, or on a schedule. Kept playbooks, and which job runs on which model, are saved in
  the project's ClickUp Doc. See `docs/workspace.md`.

![CONFIG > PLAYBOOKS: a playbook drafted from three similar cards, waiting, and the starters in use](previews/config-playbooks-dark.png)

### New in 3.0-alpha: the documenter

- **Business documentation on request.** A new documenter agent writes screen walkthroughs
  with screenshots, feature guides, FAQs, release notes and process analysis for the people
  who use your product, and publishes them to the project's ClickUp Doc when its card is
  done. Pages are updated in place on later runs; the card links to each page. See
  "Documentation and the wiki" in `docs/workspace.md`.

![CONFIG > Integrations > Wiki: the ClickUp Doc and the pages published so far](previews/config-wiki-dark.png)

### New in 3.0-alpha: project memory

- **The team remembers.** Each project has a memory of architecture, conventions,
  decisions, pitfalls, commands and project words, kept in Amalia's workspace. Every run
  gets it in its goal.md (pinned and most used first, within a token budget), and the AUDIT
  view shows which entries each run received. After a card is done, a cheap read-only
  curator proposes up to three new entries; you KEEP, EDIT or DROP them on HOME or in
  CONFIG > MEMORY. Secrets are refused. In the OFFICE, the lounge bookshelf is the memory:
  proposals glow until you decide. See `docs/workspace.md`.

![CONFIG > MEMORY: entries by kind, proposals waiting, and what a run gets](previews/memory-config-dark.png)

### New in 2.13

- **Email as a development channel.** Send `[amalia acme/store ready] Add a sitemap` to start
  a card, or `[amalia acme/store po] ...` to brief the Product Owner; with direct mode on,
  authenticated mail becomes a card at once. Amalia watches the pull requests its runs open
  and emails you when one is ready, when CI fails and when it is merged. Reply APPROVE to
  merge (green checks only), CLOSE, FIX, or write review feedback, which lands on the pull
  request and goes back to the team to update the same branch. See `docs/workspace.md`.

![Board: pull request badges from the watcher; Home: a FIX reply carried out](previews/board-prs-dark.png)

### New in 2.12

- **Goals, rules and delivery.** CONFIG > GOALS & RULES sets, per customer and per project,
  what the work is for (goals with targets), how it must be done (rules, optionally reviewed
  on every task) and where code goes: "all code is pull requested to development, people
  merge" is three settings. Every run's goal.md carries them, the Product Owner plans toward
  the goals, and for dispatcher runs a git hook refuses pushes to protected branches and
  `gh pr merge` is blocked when people merge. See `docs/workspace.md`.
- **Email about agents.** Two new email events, *pull request opened* and *an agent reported
  a failure*, and filters for which projects and which agents email you (CONFIG > Email).

![CONFIG > GOALS & RULES: goals, rules, delivery and what every run gets](previews/goals-project-dark.png)

### New in 2.11

- **Audit any agent.** OPS > AUDIT (or AUDIT on a Fleet card, or under a span in TRACE)
  shows one agent in full: its system prompt, model, tools and skills with file hashes, the
  customers, projects and runs it worked in, every request it received and from whom with
  the task brief, every request it sent to others, its reports and narration. Filter by
  customer, project, run and period, and export Markdown or JSON. Also `node _audit.mjs
  <agent>`. Transcript prompt text is never shown; see `docs/tracing.md`.

![AUDIT: the worker's identity, where it works and what it was asked](previews/audit-worker-dark.png)

### New in 2.10

- **A new Amalia mark.** A swallow in flight under a small gold crown. In the console's top
  bar it is a line icon drawn with the same stroke as the rail icons, in the theme's accent;
  the favicon, the Godot app icon and the office title use the filled tile, a white swallow
  on a rounded square that runs from blue to violet. See `docs/brand/README.md`.
- **Amalia is the queen of all the monsters.** The orchestrator now has a look of her own,
  the new `queen` body: a plump violet monster in a crimson cape with an ermine hem and
  collar, curled horns, a jewelled crown that glints, and a scepter whose orb glows while
  she hands out work. She holds court in the office's core, on her Fleet card and at the
  heart of the Graph, and acts out every mood like the rest of the crew. Restyle her in
  CONFIG > Looks like any agent; `queen` is also in the body list for anyone else.

![Amalia, the queen of all the monsters, with her crew](previews/queen-dark.png)

![The new mark: the filled tile and the line icon](previews/brand-mark.png)

### New in 2.9

- **Agents go to the lounge when they run out of work.** An agent with no open cards (backlog,
  ready, in progress, review, needs you or blocked) that is not working or waiting walks to the
  lounge, in the team room and in a lounge corner of every room in the bird's-eye view. Critics
  wait there until a producer calls them. The header counts who is on a break.
- **Livelier agents.** A walk cycle with footsteps and dust, a squash when they land, an emote
  balloon and a pop on every mood change, confetti on PASS, smoke on FAIL, an idea bulb while
  working, a stretch at an idle desk, sticky notes on the desk for each open card, and lounge
  activities: sipping coffee, turning pages, cheering at foosball, scrolling a phone, napping
  under a blanket. The console avatars pop, emote, sparkle and stretch the same way, and still
  stop moving when your system asks for reduced motion.
- **CONFIG menu.** A new rail menu, opened like OPS, holds everything you set up:
  **Customers** (new and edit: name, time zone, hours, days, conventions, pause and weekly
  budgets, background), **Projects** (new and edit: folder, base branch, platform, team roles,
  model cap, work-in-progress limit, telemetry, per-run limits, spend and background),
  **Integrations** (GitHub and ClickUp, sync status, SYNC NOW), **Email** (notifications,
  digest, inbound mail, SEND TEST EMAIL) and **Looks**, which moved here from the rail.

![CONFIG: a project's team, limits and spend](previews/config-projects-dark.png)

![The lounge: agents with nothing to do take a break](previews/office-lounge-team-dark.png)

### New in 2.8

- **The Product Owner asks before it guesses.** Write to it from Home, the office's team chat
  (PRODUCT OWNER, `@po`), email or the chat. It plans the backlog, or, when the request is
  vague or you tick **Ask me questions first**, it gives you a **todo**: its orientation
  (what it would do and why) and its questions, each with options and a suggestion. Answer
  on Home, the board, the office (one question per message), by email (numbered replies) or
  say "go with your suggestions"; your answers go back to it and it writes the backlog.
  The runner answers these messages headless, with read-only tools, one at a time.

![A todo from the Product Owner on Home](previews/home-todo-dark.png)

### New in 2.7

- **Work with a team from its room.** The office's team view now has the project's board on
  the wall (every lane, click a card to start, park, block, re-role or answer it) and a team
  chat: write to the whole team, `@` one agent, answer a card that needs you or steer a
  running one, and watch the message fly to them.
- **A real lounge.** Agents with nothing to do take a break: coffee at the bar, foosball,
  a nap on the sofa under the lamp, and a dash back to the desk when work arrives.
- **Always Amalia.** The office now asks the console for the name, so a desktop run or an
  old link never falls back to another one.

![A team's room: the board, the lounge and the team chat](previews/office-team-dark.png)

### New in 2.6

- **Amalia, with a mark of its own.** Amalia is now the default name everywhere people read it
  (console, office, orchestrator "A.M.A.L.I.A.", email). The mark is a cobalt-on-cream
  azulejo tile with an andorinha, the swallow of Portuguese ceramics, in flight; see
  `docs/brand/README.md`. `ALBERT_BRAND_NAME=Albert` brings the old name back; identifiers,
  folders, the `/albert` command and email reply tags are unchanged.
- **The Office.** The WORLD tab is now OFFICE and opens on a bird's-eye view of every team:
  each project is a room, grouped by customer, with its agents in their current mood, a wall
  board, a status badge (running, needs you, asleep, blocked, paused) and a ticker. Click a
  room to walk into that team's office: windows with day or night sky, the project's real
  cards on a wall board, plants, a lounge, and only the zones its team uses. The data comes
  from the new `/api/office`. See `world/README.md`.

![The office: every team at a glance](previews/office-overview-dark.png)

### New in 2.5

- **Moods.** Agents act out what they are doing, in the world and on every avatar in the
  console: typing at a laptop while working, snoring through a usage limit or a quiet spell,
  fuming (red flush, steam, an anger mark) when work fails or a card is blocked, hopping with
  sparkles on a PASS, and holding up a question mark when a card needs you. The LOOKS tab
  shows any agent in every mood. See `world/README.md`.
- **Gmail.** `ALBERT_GMAIL_ADDRESS` and an app password are all email needs. Albert sends from
  that address and reads only replies sent to `you+albert@gmail.com`, so it can share your
  inbox. See `docs/docker.md`, section 7.
- **Your name for it.** `ALBERT_BRAND_NAME=Amalia` (the default since 2.6) renames everything people read: the console,
  the orchestrator ("A.M.A.L.I.A."), the world and email. Identifiers stay, so nothing breaks
  and replies to older mail still land. The name check and the full rename plan are in
  `docs/proposals/rename.md`.

![One agent in every mood](previews/world-moods-dark.gif)

---

## See it

**Fleet**: every agent as a card, grouped by role, with its model tier, live status, and
heartbeat.

![Fleet view](assets/fleet.png)

**Comms**: a live feed of who dispatched what to whom (`A.L.B.E.R.T. -> loop-worker`,
`loop-verifier-dev -> A.L.B.E.R.T.`), streamed over Server-Sent Events.

![Comms view](assets/comms.png)

**Sessions**: the full history of every run across every project: goal, status,
iterations, tokens, PRs merged, with drill-in to each run's task list and logs.

![Sessions view](assets/sessions.png)

**Chat** - a fly-up direct line to A.L.B.E.R.T. on any view. A read-only concierge answers
run questions from live state in seconds; a "tell Albert to..." message queues in the run's
inbox, the orchestrator folds it into its next wake, and the reply lands back in the
conversation (and in the Comms feed).

![Chat dock over the graph view: the user steers task priorities and A.L.B.E.R.T. acknowledges](assets/chat.png)

**Board**: customers and projects on the left, seven columns from BACKLOG to BLOCKED, the
dispatcher's state, and the project's recurring cards and triggers.

![Board view: an Acme Retail project with cards in backlog, ready, in progress and blocked, plus a weekday schedule and a GitHub trigger](assets/board.png)

The same board in the light theme, and two other projects on their own floors (an image for
Widgetworks, a garden for Globex):

![Board view in the light theme on the customer's office floor](previews/kanban-light.png)

| ![Board on a project image floor](previews/kanban-image-floor.png) | ![Board on a garden floor, light theme](previews/kanban-garden-floor.png) |
|---|---|

**Planning**: the Product Owner's backlog after the Project Manager assigned it. Each card
shows its agent, its model, what it runs after (gold while it waits) and the PM's note.

![Board planned by the product team: cards assigned to worker, designer and researcher, with dependencies](previews/kanban-planned.png)

**Integrations**: a project connected to GitHub. Labeled issues arrive in BACKLOG with a
GH badge and an EVENT tag; SYNC NOW asks the runner to sync at once.

![Board with the GitHub and ClickUp panel open and two imported issues in BACKLOG](previews/board-integrations-dark.png)

**Costs**: spend per customer and project against their budgets, the daily trend, the model
tier split and the most expensive runs.

![Costs view: KPI tiles, daily spend stacked by customer, customer and project budgets](previews/costs-dark.png)

**Looks**: restyle any agent and set customer and project floors.

![Looks tab: one card per agent with body, eyes, wears and color](previews/looks-editor-dark.png)

**Trace**: one run as a flame chart of wakes, chunks, producers and critics, with who is
working right now and their narration.

![Trace view: a run's spans as a flame chart, with the agents currently working and their narration](assets/trace.png)

**World**: the same run in a Godot office, live over the console's event stream.

![Albert World: agents at their desks grouped as planning, producers, critics and maintenance, with packets flowing to the core](assets/world.png)

The monsters in the soft style, happy, busy and sad:

![Eight monsters in the soft shaded style with their moods](previews/world-monsters-dark.png)

Each project's floor, dark and light, and every look the agents can wear:

![The office on three floors, dark and light](previews/world-floors.png)

![Every body, eye style, accessory and color](previews/looks-gallery-light.png)

Six moments of one run, and a [GIF](previews/world-preview.gif) and [video](previews/world-run.mp4) of all of it:

![Albert World highlights: planning, parallel producers, a FAIL verdict, a chat steer, a usage-limit sleep and the pull request](previews/world-highlights.png)

---

## Quickstart (Docker Desktop)

```bash
git clone https://github.com/Sdraugel/albert.git
cd albert
docker compose --profile demo up -d demo     # sample data on http://127.0.0.1:4499, no login needed

cp .env.example .env                         # set ALBERT_PROJECTS_HOST_DIR and a Claude login
docker compose up -d                         # console on http://127.0.0.1:4400, runner dispatching cards
```

Then put work on a board, from the BOARD tab, the chat, or the runner's `albert` command:

```bash
docker compose exec runner albert run "Add a health endpoint with build info" --project shop
docker compose exec runner albert status
```

Everything about credentials, platforms, webhooks and Grafana is in [docs/docker.md](docs/docker.md).

## Quickstart (Linux and macOS, no Docker)

```bash
./install.sh --with-hooks                    # skill, agents, workflow, runtime and tracing hooks
node console/server.mjs                      # http://127.0.0.1:4400
node ~/.claude/agent-runs/_dispatch.mjs run  # optional: the dispatcher for boards and schedules
node ~/.claude/agent-runs/_cli.mjs run "<goal>" --project <folder>   # a READY card for it
```

Or run `/albert "<goal>"` in any Claude Code session, exactly as on Windows.

## Quickstart (Windows)

Requirements: **Windows 10/11**, **PowerShell 5.1+**, **Node 20+** (Node 26 recommended),
and **[Claude Code](https://claude.com/claude-code)** already installed and signed in.

```powershell
git clone https://github.com/Sdraugel/albert.git
cd albert
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

The installer copies the harness (the `/albert` skill, the agent roster, the parallel
executor, and the event emitter) into your Claude Code config, puts the run store at
`%LOCALAPPDATA%\Albert\agent-runs` (outside `.claude`, which Claude Code protects from
unattended writes; a store from an earlier install is moved there), resolves every
machine-path template token to your own home directory, and offers to register the console
as an always-on background task. Nothing personal from the author's machine is shipped or
installed; the installer generates everything from your environment.

Then, in any Claude Code session inside a project you want worked on:

```
/albert "Add pagination to the users API and cover it with tests"
```

Open the console at **http://localhost:4400** and watch it run.

Optional, to talk to the orchestrator from the console (requires **Python 3.12** via the
`py` launcher):

```powershell
cd chat
.\setup.cmd     # one-time: builds the venv and installs Chainlit + the Claude Agent SDK
.\start.cmd     # serves the chat on 127.0.0.1:4401
```

Then hit the **CHAT** button in the console's nav rail. Details and caveats are in
[chat/README.md](chat/README.md).

To try the UI before you run anything real, boot it against the bundled synthetic demo
data:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DemoOnly
```

To remove everything:

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

---

## How it works

**Plan, then fan out.** `A.L.B.E.R.T.` sends the goal to a planner that writes a
dependency-ordered `tasks.json`, assigning each task a model tier (haiku / sonnet / opus)
and a disjoint file scope. Independent tasks in the same chunk then run **concurrently**,
each in its own git worktree, so a five-task chunk finishes in about the time of its slowest
task, not the sum.

**Producers never grade themselves.** Every producer result is checked by independent
critics before it counts: a verifier re-runs the task's checks from a clean tree, a QA agent
exercises real user journeys and edge cases, and for research work a skeptic tries to refute
the claimed result and rejects if uncertain. A task is done only with captured evidence.

**Merge on sign-off, gate the dangerous stuff.** With merging enabled, a chunk's PR merges
automatically once code-review and QA pass. Deploys, migrations, and other irreversible
steps stay gated behind an explicit `allow_deploy: true` in the goal, and `stop_after` gives
you a review checkpoint whenever you want one.

**Talk to it while it runs.** The chat's concierge is a headless Claude Code session with a
read-only tool surface over the run store, so status questions get answered from real state,
never from memory. Steering is asynchronous by design: messages queue as files in the run's
`inbox/`, and the orchestrator drains the inbox at the top of every wake, before even the
budget guard, so a "stop" always lands. A steer can reprioritize and re-scope, but it can
never weaken a gate, delete a task, or reverse a critic's rejection.

**Observability without hooks.** The console tails Claude Code's own session transcripts
plus the harness event stream. There are no hooks in your critical path. A single adapter is
the only thing that reads a transcript, and it emits an allowlist of structured metadata
only (agent types, counts, timings, token totals, run titles). Prompt and response bodies
are never read into the console or sent to the browser. Privacy is structural, not a
setting.

### The roster

| Class | Agents | Job |
|---|---|---|
| Orchestrator | `A.L.B.E.R.T.` | Decomposes the goal, assigns model tiers, routes results |
| Planner | `loop-planner` | Writes and re-writes the dependency-ordered task list |
| Product team | `loop-product-owner`, `loop-project-manager` | Chat personas: the PO writes the backlog, the PM assigns roles, orders the cards and starts the work |
| Producers | `loop-worker`, `loop-data-scientist`, `loop-designer`, `loop-researcher`, `loop-devops` | Do the actual work, one task at a time, in a fresh context |
| Critics | `loop-verifier-dev`, `loop-qa`, `loop-skeptic-research` | Independently verify, QA, and try to refute |
| Maintainers | `loop-cleanup`, `loop-scribe` | Keep the tree merge-ready; own the human-readable report |

The installer also bundles generic, self-contained copies of the general helper agents the
harness leans on (code review, security review, performance review, docs, refactor,
codebase search) so a fresh clone works out of the box.

---

## Configuration

Runs are configured through the goal itself and a small set of policy knobs the harness
reads from each run's `goal.md`:

- `merge_policy`: `none` (leave PRs open for you) or `auto_on_signoff` (merge when
  code-review and QA pass). Hands-free merging also requires you to grant a `gh pr merge`
  permission rule in your Claude Code settings.
- `allow_deploy`: `false` by default. Deploys and irreversible actions refuse to run
  without it.
- `stop_after`: insert a review checkpoint (for example, after the first PR).

---

## Privacy and security

The console is local-only and read-only, holds no credentials by default, and never
forwards transcript bodies to the browser. The optional chat is a separate local service on
`127.0.0.1:4401` that reuses your existing Claude Code login (no API keys stored); the
console stays read-only, and every chat write travels through the run store on disk, never
through the console server. The harness runs autonomous agents that edit code and (if you
opt in) merge PRs, so run it on repos you can reset and review the goal policy first. In
Docker, the runner works only on the projects folder you mount, in `acceptEdits` mode with an
explicit allowlist, and every port is published on `127.0.0.1` only. Full
details, including the optional usage strip and the credential handling, are in
[SECURITY.md](SECURITY.md).

---

## License

This project is source-available under the **[PolyForm Noncommercial License 1.0.0](LICENSE.md)**.

You may use, modify, and share it for any noncommercial purpose, personal projects,
research, education, nonprofits, and government all qualify. You may **not** sell it or use
it for commercial advantage, and if you redistribute it you must keep the license and the
`Required Notice:` credit line intact.

Note this is a source-available license, not an OSI-approved "open source" license, because
it restricts commercial use. See [LICENSE.md](LICENSE.md) for the exact terms and
[NOTICE](NOTICE) for the credit requirement.

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).
