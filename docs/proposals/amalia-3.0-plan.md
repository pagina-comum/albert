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
