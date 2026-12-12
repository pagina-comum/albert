# Amalia 3.0 plan

Date: 2026-12-12. Builds on `software-companion-roadmap.md` and on 2.13 (pull request watcher,
email reply commands, delegation by email).

## Decisions taken with the owner

| Question | Answer | Consequence |
|---|---|---|
| Themes | Memory and playbooks; intake and planning; quality | The pull request companion extras (review threads, CI log fixes, console PR page) wait for a later version; the 2.13 email loop stays as it is. |
| Who uses it | Only the owner | Console stays on localhost with no login; no roles, no client portal. |
| Second channel | Google Chat | A Google Chat app for alerts, approvals, answers and new work, next to email. |
| Releases | None | No release notes, version bumps, preview environments or deploys. Work ends at a merged pull request. The release half of "quality and releases" is dropped. |
| Project memory | In Amalia's workspace | Nothing is committed to the repositories; memory is private, edited in CONFIG. |
| Playbooks | Flaky tests and coverage; security sweep | Dependency updates, docs refresh and framework upgrades are left out. |
| Intake sources | ClickUp tasks; email and chat | GitHub issues and error trackers keep today's behaviour (GitHub import as is, no Sentry). |

## Order of work

0. **Prove one real run** (carried over, still open): one card on a test repository through
   the runner container with a real Claude login, to a merged pull request, with the email
   loop. Every later phase is measured against real runs, so this comes first.
1. **Project memory** (feeds every later phase and makes runs cheaper).
2. **Google Chat channel** (the place where triage questions and approvals arrive).
3. **Intake and triage** (ClickUp, email, Google Chat).
4. **Playbooks** (flaky tests and coverage, security sweep).
5. **Quality and model tuning** (needs a few weeks of run history).
6. **Planning and progress** (estimates come from the same history).
7. **Visual improvements and interactions** (owner's addition). Spread across the phases: each
   phase ships its own screens and office pieces (section 7 lists which), and a final polish
   pass covers the rest.

Each phase ships on its own, with tests, docs, previews and a version bump (3.0-alpha after
phases 1 and 2, 3.0-beta after 3 and 4, 3.0 after 5 and 6).

## 1. Project memory

**Data.** `customers/<c>/memory.json` (customer level) and `customers/<c>/projects/<p>/memory.json`
(project level), written only by `_workspace.mjs`. Each entry:
`{ id, kind, text, source, evidence, created, updated, last_used, uses, pinned, status }`.
- `kind`: architecture, convention, decision, pitfall, command (how to build, test, run), glossary.
- `source`: you, product-owner, run `<run-id>` (with the card), playbook.
- `status`: active, proposed (waiting for you), retired.

**Into every run.** `renderGoalMd` adds a `## Project memory` section: pinned entries first,
then the most used and most recent, within a size budget (default 2,000 tokens, per project).
The Product Owner and Project Manager prompts get the same block. The audit view records the
hash of the memory block each run received, so you can see what an agent knew.

**Learning.** After a card finishes, a small curator step (Haiku, read-only) reads the run's
summary, verdicts and failures and proposes at most three entries ("tests need `TZ=UTC`",
"the cart API lives in `services/cart`"). Proposals wait on HOME under MEMORY with KEEP, EDIT
and DROP. A project setting `memory.auto_accept` lets low-risk kinds (command, glossary) through
without asking. Entries unused for 90 days are suggested for retirement.

**Console.** CONFIG > MEMORY: list per customer and project, filters by kind, edit, pin, retire,
and "what a run gets" preview. Commands: `memory add|list|retire`, `memory preview <c> <p>`.

**Privacy.** Memory never leaves the workspace except inside run prompts. Entries are checked
against the secret patterns of phase 4 before saving; a match is refused.

## 2. Google Chat channel

**What you get.** A direct message with the Amalia app (or a space per customer):
- alerts with the same events and filters as email (needs you, PR opened, CI failed, merged,
  budget, sync failing, triage questions, digest);
- cards with buttons: APPROVE, CLOSE, FIX on pull requests; one button per option on
  Product Owner questions; KEEP and DROP on memory proposals;
- messages to the app become work, with the email grammar: `acme/store ready Add a sitemap`,
  `acme/store po Let shoppers save carts`, or a reply in a card's thread as feedback.

**How it connects.** A Google Chat app in a Google Cloud project, set to deliver interaction
events through Cloud Pub/Sub. The runner pulls from the subscription, so no public URL or tunnel
is needed, and replies through the Chat API with the app's service account. The service
account key is mounted read-only into the runner (`ALBERT_GCHAT_CREDENTIALS`), like the other
secrets; the console never sees it. A notifications-only fallback uses a space's incoming
webhook URL.

**Rules.** Same as email: only allowed users (by their Google account address) are acted on;
Google Chat identifies the sender, so approvals from an allowed user count as authenticated;
merge still needs green checks; anything from chat that creates work follows the project's
rules and never merges or deploys by itself. Messages and button clicks are recorded on HOME
next to email instructions.

**Requirement.** Google Chat apps need a Google Workspace account (not a personal Gmail
address). The plan assumes the owner has one; see open questions.

## 3. Intake and triage

**Sources.** New ClickUp tasks with the chosen tag (today they go straight to BACKLOG), new
emails and Google Chat messages without a ready or backlog word. They land in an INTAKE list
on HOME instead of the board.

**Triage by the Product Owner** (runner, one item at a time, Sonnet by default):
- finds duplicates on the board and in intake, and merges them with a note;
- classifies bug, feature or chore, sets a priority, links a goal, and estimates size (S, M, L);
- for bugs, writes acceptance criteria that start with "a failing test reproduces it";
- if something is unclear, asks: on the ClickUp task as a comment, by email reply, or in the
  chat thread. Your answer resumes the triage;
- the result is a proposed card with the reasoning, waiting for ACCEPT, EDIT or REJECT, unless
  the project's `intake.auto_accept` allows small chores and bugs through to BACKLOG.

**Never** starts work: a triaged card goes to BACKLOG; moving it to READY stays with you or the
Project Manager under the project's rules. Imported text stays fenced as untrusted, as today.

## 4. Playbooks

A playbook is a saved recipe: goal template, roles, checks, guardrails and an optional schedule.
CONFIG > PLAYBOOKS lists them per project with RUN NOW and a schedule (it becomes a recurring
card, using the existing schedules and their hourly floor, cap and auto-pause).

**Flaky tests and coverage.**
- Runs the project's test command several times (default 5) in a clean worktree and records
  tests whose result changes; one card per flaky test with the failing output and the run
  count, assigned to the worker with "find the cause, no retries or sleeps added" as a rule.
- Runs the project's coverage command and picks the least covered files that changed in the
  last 30 days; one card per file with a target (default +15 points), tests only, no
  production code changes unless a bug is found (then a separate card).
- Needs `test_command` and `coverage_command` on the project (CONFIG > Projects); the planner
  suggests them from the repository on first use.

**Security sweep.**
- Dependency audit with the stack's own tool (`npm audit`, `pip-audit`, `dotnet list package
  --vulnerable`, `cargo audit`, when present) and a built-in secret scan of the working tree
  and recent history (zero dependencies, regex set with entropy check).
- Findings go to a SECURITY report on the project; fixable ones become cards (upgrade within the
  allowed range, rotate and remove a secret). Secret values are never written to cards, emails,
  chat or logs: only file, line and kind.
- Runs read-only except on its cards; a security card always needs `security-reviewer` sign-off.

## 5. Quality and model tuning

**Measures** per agent role and model, per project and overall, from run events and verdicts:
first-pass PASS rate, escalations, retries, critic FAIL reasons, tokens and dollars per
completed card, and time to done.

**QUALITY view** (under OPS): a table per role and model with trend sparklines, the worst
failure reasons, and a cost per completed card chart. Follows the console's chart rules and
both themes.

**Suggestions**, only with enough samples (default 10 cards): "designer on Sonnet passes first
time 45%, on Opus 85%; cost per completed card is lower on Opus", or the reverse to save money.
APPLY changes the role's model in `roles.json` through the workspace module, recorded in the
audit. Nothing changes on its own.

## 6. Planning and progress

**Goals with progress.** A goal gets an optional target date and linked cards (the Product Owner
links them at triage). Progress is done cards over linked cards, shown on CONFIG > GOALS, HOME
and the board header.

**Estimates.** The Project Manager estimates tokens, dollars and hours per card from finished
cards with the same role, labels and size (median and range). Cards show "est. $1.20, 40 min".
The estimate is compared with the result after the run, so estimates improve and the quality
view can show how far off they were.

**Forecast.** For a goal with a date: remaining estimated work against the customer's allowed
hours, budget and the project's WIP limit gives a likely finish date and a warning when it slips.
A weekly progress summary goes by email and Google Chat.

## 7. Visual improvements and interactions

### The office (Godot)

**Talk to the team where they sit.**
- Click an agent: a side panel with what it is doing now, its current card, the files it
  touched, its last verdicts, its cost today, and links to its AUDIT and trace. Buttons: ASK
  (a question to that agent, becomes a note on its card), REASSIGN, and PAUSE for that role.
- Click a desk: filters the wall board and the feed to that role.
- Hover any agent: a speech bubble with its current step in plain words, from span events.
- Drag cards on the wall board between columns, with the same rules as the BOARD tab (backlog,
  ready and blocked for you), and drop a card on an agent to assign it.
- Right-click (or long-press) a card: START NOW, PARK, ANSWER, OPEN.

**New rooms for the new work.**
- **Intake desk** at the door: new ClickUp tasks, emails and chat messages arrive as envelopes;
  the Product Owner opens them, stamps them BUG, FEATURE or CHORE, and files duplicates in a
  bin. Clicking an envelope opens its triage.
- **Memory library**: a bookshelf that fills as the project learns; new proposals glow until you
  keep or drop them; agents walk to it before a run and carry a book back (the memory block).
- **Test lab** for the flaky-test playbook: a bench where a test is run five times with green
  and red lights; flaky ones flicker and become cards. A coverage meter on the wall.
- **Security vault** for the sweep: a door with a dial; findings appear as locked boxes,
  opened by the security reviewer when fixed. Secret findings show only a padlock, never text.
- **Quality wall** in the team room: a small leaderboard of pass rates per role and model.
- **Goal banners** over each team's area with a progress bar and the target date; confetti
  when a goal reaches 100%.

**Livelier agents.**
- Paths around furniture instead of straight lines, small walking animations per body kind.
- Agents hand each other things they really exchange: a folder for a brief, a stamp for a
  verdict, a book for memory, an envelope for an email or chat message.
- Emotes over heads: a light bulb when a memory entry is proposed, a question mark for a
  question to you, a wrench while fixing CI, a shield in the security vault.
- Queen Amalia walks to a team when you message it and reads the message aloud in a bubble.

**Camera and comfort.**
- Zoom with the wheel or pinch, pan by dragging, double-click a team to fly in, a minimap in a
  corner, and keyboard shortcuts (1 to 9 jumps to a team, F follows the busiest agent).
- Day and night: the windows follow each customer's local time; lights dim outside allowed
  hours and the team heads to the lounge.
- Optional sound: soft typing, a chime for PASS, a low tone for FAIL, the espresso machine.
  Off by default, one switch in the office header.
- Replay: a timeline under the office to scrub back through a finished run, with play, pause
  and speed, drawn from the same span events as the trace.

### The console

**Moving around.**
- A command palette (Ctrl or Cmd plus K): jump to any customer, project, card, agent, run or
  setting, and run actions such as "new card in acme/store", "run security sweep", "pause
  globex".
- Keyboard shortcuts across views (G then H for HOME, G then B for BOARD, N for a new card, ?
  for the list), shown in a help overlay.
- A breadcrumb of customer, project and card in the top bar, clickable.

**Doing more in place.**
- Inline editing on board cards: title, role, model, priority and labels with one click, saved
  with the same rules as today.
- A card drawer instead of dialogs: opens from the right with the card's whole story (goal,
  questions, runs, pull requests, memory used, cost and estimate), comments, and actions.
- Bulk actions: select several cards to move, assign, label or park them together.
- Toasts for what just happened (card created, email sent, merge refused and why) with UNDO for
  your own board moves for ten seconds.
- Live presence on cards: a small avatar of the agent working on it, animated in its mood, and a
  progress ring from the run's chunk count.

**New screens, drawn with the existing chart rules.**
- MEMORY (CONFIG): cards per entry with kind colour, source, uses and last used; a "what a run
  gets" preview.
- INTAKE (HOME): a triage inbox with the Product Owner's proposal beside the original text,
  ACCEPT, EDIT and REJECT, and keyboard triage (J, K, A, R).
- PLAYBOOKS (CONFIG): one tile per playbook with the last result, next run and RUN NOW.
- QUALITY (OPS): pass rate per role and model over time, cost per completed card, estimate
  error, and suggestion cards with APPLY.
- GOALS: progress bars, burn-up chart toward the target date, and the forecast band.
- SECURITY (project): findings by severity with status, never secret values.

**Look and feel.**
- A refreshed visual pass on both themes: softer panels, consistent spacing and type scale,
  clearer empty states with a small agent illustration, and focus rings for keyboard use.
- Motion with purpose: cards slide between columns when the dispatcher moves them, new feed rows
  fade in, and everything respects reduced motion.
- Accessibility check (contrast, keyboard paths, screen reader labels) on every view, with the
  smoke test extended to cover it.
- Responsive layout down to a tablet width, so approving and answering work from an iPad.

### Google Chat cards

Designed to match the console: the Amalia mark, the card's project and role colour, the agent's
avatar image, and buttons laid out the same way as on HOME, so an approval looks the same
everywhere.

### Where each piece ships

| Phase | Visual and interaction pieces |
|---|---|
| 1. Memory | MEMORY screen, memory library room, book hand-offs, light-bulb emote |
| 2. Google Chat | Chat card design, Amalia reading messages aloud, envelope hand-offs |
| 3. Intake | INTAKE inbox with keyboard triage, intake desk room |
| 4. Playbooks | PLAYBOOKS tiles, SECURITY screen, test lab and security vault rooms |
| 5. Quality | QUALITY view, quality wall |
| 6. Planning | GOALS progress, burn-up and forecast, goal banners and confetti |
| Polish pass | Command palette, shortcuts, card drawer, inline edit, bulk actions, toasts and undo, agent side panel, drag to assign, camera, minimap, day and night, sound, replay, visual refresh, accessibility, tablet layout |

## Not in 3.0

- Releases, version bumps, preview environments and deploys (owner's choice).
- Logins, roles, team or customer access (single user).
- GitHub issue triage and error-tracker intake (not chosen; GitHub import keeps working as now).
- Dependency-update, docs and framework-upgrade playbooks.
- Pull request companion extras: review threads as tasks, CI log fixes, a console PR page.
- Slack and Teams.

## Open questions (assumed answers in brackets)

1. Do you have a Google Workspace account for the Chat app? [Yes. Without one, only
   notifications through an incoming webhook are possible, and only into a Workspace space.]
2. Should triage questions be posted on the ClickUp task where everyone on it sees them, or
   only sent to you? [Posted on the task.]
3. Memory proposals: review each one, or accept commands and glossary automatically? [Review
   each one at first; turn on auto-accept per project later.]
4. Which stacks do your projects use, so the playbooks ship the right test, coverage and audit
   commands first? [Node and .NET first, then Python.]
5. Playbook schedules: flaky tests and coverage weekly, security sweep weekly and on every
   dependency change? [Weekly for both, Sunday night in the customer's time zone.]
6. Office sound and replay: worth including in 3.0, or later? [Included, sound off by default.]
