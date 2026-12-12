# Amalia as a software companion: roadmap

Date: 2026-12-12. Scope decision: Amalia stays a **software companion**, a virtual development
team you delegate software work to. Personal assistant work (replying to your own email or
messages, house automation) is out of scope. Email, chat and the console stay, but only as
ways to hand work to the team, answer its questions and approve what it ships.

The order below puts proof before features: nothing so far has run against a real Claude
login in the container, so step 0 comes first.

## 0. Prove one real run end to end

- Build both Docker images in CI and run the compose stack on a sample repository.
- One real card: backlog, Product Owner, Project Manager, dispatcher, run, pull request to
  `development`, the delivery guard refusing a direct push, email on the pull request.
- Record what broke, fix it, and keep the sample as a nightly smoke test (a recurring card on
  a throwaway repository with a small token budget).

## 1. Pull request companion (highest value)

Amalia's work does not end when it opens a pull request.

- **Review comments become work.** Each unresolved review thread on an Amalia pull request
  becomes a task on the same card. The fix is pushed to the same branch, and the run replies
  on the thread with what changed.
- **Red CI becomes work.** A failed check pulls the job log (`gh api`), and a worker fixes it
  with the failing command as its verify step. After three failed attempts, the card goes to
  NEEDS YOU with the log excerpt.
- **Keep it mergeable.** When the base branch moves, rebase or merge it in, re-run verify, and
  ask only on real conflicts.
- **Pull request page in the console.** The diff, checks, threads and Amalia's verdicts in one
  place, with APPROVE and REQUEST CHANGES. A request becomes tasks, not just a comment.

## 2. Issue intake and triage

- New GitHub or ClickUp issues go to the Product Owner first. It deduplicates them, labels
  them, links them to a project goal, and asks the reporter its questions on the issue
  itself. Only clear issues reach BACKLOG.
- Bug reports start with a failing test that reproduces them (a regression test first), then
  the fix.
- Error alerts (Sentry, or a log webhook through the existing event triggers) become bug
  cards with the stack trace attached as untrusted data.

## 3. Project memory

- A per-project `knowledge.md`: architecture, conventions found in the code, decisions and
  their reasons, known gotchas. The scribe updates it after each run, and you can edit it in
  CONFIG.
- It goes into every brief, so agents stop rediscovering the codebase. Each run gets cheaper
  and more consistent.
- Optional decision records (ADRs) for choices a run had to make, linked from the card.

## 4. Playbooks: run templates for recurring engineering work

Saved cards with roles, gates and a schedule, started with one click or a cron expression:

| Playbook | What it does |
|---|---|
| Dependency update | Weekly. Bumps within the semver range, runs the tests, one pull request per risky major version. |
| Flaky test hunt | Reruns the suite, isolates the flaky tests, fixes them or quarantines them with an issue. |
| Coverage raise | Adds tests for the least-covered files that changed recently. |
| Security sweep | Secret scan, dependency advisories, license check; fixes land as pull requests. |
| Docs refresh | Updates README and API docs from the code that changed since the last run. |
| Framework upgrade | A multi-chunk migration (for example a major Angular or Node version) with a checkpoint per chunk. |

## 5. Planning and progress toward goals

- **Goal progress.** Each goal from CONFIG > GOALS & RULES shows its cards, done against open,
  and a target date. A goal without cards gets a nudge to the Product Owner.
- **Estimates from history.** The Project Manager estimates tokens, cost and duration for each
  card from similar past cards, and the board shows the estimate against the actual.
- **Milestones.** Group cards into a milestone with a date. The dispatcher prefers a
  milestone's cards, and HOME shows whether the milestone will make its date at the current
  pace.

## 6. Quality and model tuning

- Pass and fail rates, escalations, rework and cost for each role and model tier, over time
  (the audit data already holds this).
- Suggestions such as "designer on sonnet fails visual review 40% of the time; opus costs 2.1x
  but passes 90%". You accept a suggestion, and it changes the project's roles.

## 7. Release management

- Release notes and a changelog from the cards done since the last tag.
- A version bump pull request, and a tag or deploy only with `allow_deploy` and your
  approval.
- A preview environment for each pull request where the project has one (a preview URL, plus
  the designer's screenshots attached to the pull request).

## 8. Delegating from where you already are

- A `/amalia` command for your own Claude Code session: "turn what we just discussed into a
  card for acme/store", with your session's context written into the card.
- Approvals from your phone: push alerts (ntfy or Pushover) for NEEDS YOU, merge requests and
  failed releases, with one-tap links to the console.
- Email and chat stay as channels: an email or chat message to the team becomes a card or
  answers one, as today.

## 9. Housekeeping

- Finish the rename (phases 2 and 3 of `rename.md`).
- Nightly backup of the board and run store volumes.
- Login and per-customer access, if anyone but you will use the console.

## Out of scope

Personal inbox triage and replies, messaging on your behalf, home automation, calendar
management. These would need a different safety model (actions that cannot be undone, with
no tests to check them against), and they would pull the product away from software work.
