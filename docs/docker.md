# Albert on Docker Desktop

Albert 2.0 runs as two always-on containers, plus optional extras:

| Service | What it does | Port (host loopback only) |
|---|---|---|
| `console` | The web console: Fleet, Comms, Graph, Sessions, **Board**, **Trace** and the Godot **World** view. Holds no credentials. | `127.0.0.1:4400` |
| `runner` | The dispatcher plus headless Claude Code. Turns READY cards into runs, wakes running runs, materializes recurring cards, sleeps through usage limits, serves webhook triggers. | `127.0.0.1:4402` (webhooks) |
| `chat` (profile `chat`) | The chat concierge, in cards mode. | `127.0.0.1:4401` |
| `tempo`, `grafana` (profile `otel`) | Trace storage and a UI for Albert's spans and Claude Code's own telemetry. | `127.0.0.1:3000` |
| `demo` (profile `demo`) | A console on generated sample data. Touches nothing of yours. | `127.0.0.1:4499` |

```
            your browser
                 |
   127.0.0.1:4400 | 127.0.0.1:4401       127.0.0.1:4402 <- CI webhooks (via your tunnel)
        +--------+--------+                    |
        | console |  chat  |              +-----+------+
        +----+----+---+----+              |   runner   |  claude -p "/albert --card ..."
             | ro     | rw                |  dispatch  |----> /projects (bind mount: your code)
       +-----+--------+-----------+-------+-----+------+
       | albert-store   albert-workspace   albert-transcripts |   named volumes
       +-------------------------------------------------------+
```

## 1. Try it with sample data (no login needed)

```bash
docker compose --profile demo up -d demo
```

Open http://127.0.0.1:4499. The BOARD tab has two customers and three projects with cards in
every column. TRACE shows the active run as a flame chart. OFFICE shows every team at work, then one team up close (Godot).

## 2. Set it up for real

```bash
cp .env.example .env
```

Edit `.env`:

1. `ALBERT_PROJECTS_HOST_DIR`: the folder that holds your project checkouts. It is mounted at
   `/projects` in the runner. Use forward slashes on Windows (`C:/Users/you/source`).
2. A Claude login for the runner. Pick one:
   - **Long-lived token (recommended).** Run `claude setup-token` on your machine and put the
     token in `CLAUDE_CODE_OAUTH_TOKEN`. This works on every OS. It is the only option on
     macOS, where Claude Code keeps the login in the Keychain rather than in a file.
   - **Your host login.** Leave the token empty. The runner mounts `~/.claude` read-only and
     copies `.credentials.json` into its own home with mode 600. Set `CLAUDE_HOST_DIR` if your
     Claude folder is elsewhere. Be aware: if the runner refreshes that login, the refresh
     token on your laptop can be invalidated and you sign in again there. The token option
     avoids that.
   - **API key.** `ANTHROPIC_API_KEY` bills per token instead of using a subscription.
3. Optional `GH_TOKEN`, a fine-grained token for the repositories in your projects folder,
   so runs can push branches and open pull requests with `gh`. It also lets the GitHub
   integration comment on and close imported issues.
4. Optional `CLICKUP_TOKEN`, a ClickUp personal token, for projects connected to a ClickUp
   list. `ALBERT_SYNC_SECONDS` sets how often both integrations sync (300 by default).

Then:

```bash
docker compose up -d
docker compose logs -f runner      # "albert-runner: auth = oauth-token" and "dispatcher up"
```

If the runner starts without any credentials, it does not crash. It keeps the board,
schedules and webhooks alive, launches nothing, and the board shows **NOT LAUNCHING** with
the reason.

## 3. Put work on the board

The runner has an `albert` command on its PATH. The quickest start:

```bash
docker compose exec runner albert run "GET /health returns 200 with build info" --project shop
docker compose exec runner albert status
```

`--project` is a folder inside `ALBERT_PROJECTS_HOST_DIR`. On first use this creates a `local`
customer and a project for that folder, then puts a READY card on its board.

For real organization, set up customers and projects explicitly (`albert ws` is the full
workspace CLI):

```bash
alias albert='docker compose exec runner albert'

albert ws customer add acme --name "Acme Corp" --timezone Europe/Lisbon --allowed-hours 08:00-20:00 --days 1-5
albert ws project add acme shop --path shop            # = /projects/shop = $ALBERT_PROJECTS_HOST_DIR/shop
albert ws card add acme shop --title "Add a health endpoint" --goal "GET /health returns 200 with build info" --column ready
```

The runner picks the card up on its next tick (60 s by default). Follow it on the console's
BOARD tab. The card moves to IN PROGRESS, then REVIEW, then DONE or NEEDS YOU. Cards can also
be added from the BOARD tab itself (into BACKLOG or READY), or from the chat.

Recurring work:

```bash
albert ws schedule add acme shop --cron "30 7 * * 1-5" --title "Morning dependency audit" --goal "Run the audit, open a PR for safe bumps"
```

The full workspace model (roles, WIP limits, budgets, triggers) is described in
[workspace.md](workspace.md).

## 4. Webhooks from CI

```bash
albert ws trigger add acme shop --kind webhook --title "CI failed on main" --goal "Find and fix the failing test"
# prints the trigger id and a secret, shown once
curl -X POST -H "X-Albert-Secret: <secret>" -H "Content-Type: application/json" \
     -d '{"run":"https://ci.example/run/123"}' http://127.0.0.1:4402/hook/acme/shop/T-1
```

The port is published on loopback only. To reach it from a hosted CI system, use a tunnel
you control (Tailscale Funnel, Cloudflare Tunnel, ngrok) that forwards to `127.0.0.1:4402`.
Never widen the compose binding to `0.0.0.0`. The payload reaches the run as untrusted text
inside an `<event>` fence, never as instructions.

`--kind github --repository owner/repo --events pull_request.opened` polls GitHub with the
runner's `GH_TOKEN` instead, so no inbound port is needed.

## 5. Tracing with Grafana

In `.env`:

```
ALBERT_OTLP_ENDPOINT=http://tempo:4318
CLAUDE_CODE_ENABLE_TELEMETRY=1
OTEL_TRACES_EXPORTER=otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_ENDPOINT=http://tempo:4318
```

```bash
docker compose --profile otel up -d
```

Every finished run is exported as one trace, with the run id as the trace id. Open Grafana
at http://127.0.0.1:3000, then Explore and Tempo. The console's TRACE tab shows the same
spans without Grafana. See [tracing.md](tracing.md).

## 6. Day to day

| Task | Command |
|---|---|
| Stop launching new runs, keep everything else | set `ALBERT_DISPATCH_PAUSED=1`, then `docker compose up -d runner` |
| What is running, what waits on me | `docker compose exec runner albert status` |
| Resume a run paused at a checkpoint | `docker compose exec runner albert dispatch resume <run-id>` |
| A run's trace as OTLP | `docker compose exec runner albert trace <run-id> --otlp` |
| Back up the store and workspace | `docker run --rm -v albert_albert-store:/s -v albert_albert-workspace:/w -v "$PWD":/b alpine tar czf /b/albert-backup.tgz /s /w` |
| Upgrade | `git pull && docker compose build && docker compose up -d` (volumes are kept) |
| Start over | `docker compose down -v` (deletes every run, board and transcript) |

## 7. Email (Gmail)

Albert uses a Gmail account to email you and to read your replies. You need the address and
an app password, nothing else:

1. Turn on 2-Step Verification for the account (Google Account, Security).
2. Create an app password (Google Account, Security, App passwords; name it "Albert"). Google
   shows 16 letters in four groups.
3. In `.env`:

   ```bash
   ALBERT_GMAIL_ADDRESS=you@gmail.com
   ALBERT_GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```

4. `docker compose up -d runner`, open HOME, EMAIL SETTINGS: turn email on (the recipient
   defaults to the same address), turn on reading the mailbox, press SEND TEST EMAIL.

What happens then:

- Albert sends from `you@gmail.com` to you, with **Reply-To: you+albert@gmail.com**. Gmail
  delivers `+albert` mail to the same inbox, so you need no second account.
- Albert reads only mail addressed to `you+albert@gmail.com` (To or Cc), from the moment you
  turn reading on. The rest of your inbox is never fetched or marked read.
- Reply to a NEEDS YOU email to answer the card. Write to `you+albert@gmail.com` to give a new
  instruction; it waits on HOME for you to accept it.
- Mail from senders other than the recipients (or the **allowed senders** list) is refused,
  and Gmail's own SPF, DKIM and DMARC verdicts are honoured.

Notes:

- Google Workspace addresses work the same way. If your admin has turned app passwords off,
  use a personal Gmail account for Albert, or another provider (below).
- Change the tag with `ALBERT_GMAIL_TAG=ops` (`you+ops@gmail.com`), or set it to `none` with
  a separate Gmail account just for Albert, which then reads all new mail in that account.
- Gmail limits a personal account to about 500 messages a day. Albert sends a few dozen at
  most: one per event, plus the digest.
- Revoke access any time by deleting the app password in your Google Account.
- Another provider: set `ALBERT_SMTP_*` and `ALBERT_IMAP_*` instead (see `.env.example`) and
  `ALBERT_MAIL_INBOX` for the reply address.

From the command line:

```bash
docker compose exec runner node /opt/albert/harness/runtime/_notify.mjs send-test-now
```

Only the runner holds the app password; the console never sees it. See `docs/workspace.md`
for the events and how replies work.

## Platform notes

- **Windows.** Keep projects on the Windows drive if you edit them in Windows tools. The
  bind mount is slower than WSL2's own filesystem: large `npm install` runs in a run's
  worktree take longer. For speed, keep checkouts in the WSL2 distro (`\\wsl$\...`) and
  point `ALBERT_PROJECTS_HOST_DIR` there. The runner sets `core.autocrlf input`, so it never
  rewrites your line endings.
- **macOS.** Use `CLAUDE_CODE_OAUTH_TOKEN` (see above). VirtioFS file sharing is the fast
  default in current Docker Desktop.
- **Linux.** The runner's user is uid 1000. If your user is not uid 1000, files the runner
  creates in your projects are owned by uid 1000. Rebuild with a matching uid, or use the
  bare-metal install (`./install.sh`) instead.
- **File change events.** Docker Desktop does not deliver change notifications for every
  mount type, so the console also polls every 2 s (`ALBERT_CONSOLE_POLL_MS`).

## What the containers can and cannot do

- The runner runs `claude -p` in `acceptEdits` mode with an explicit allowlist (git, gh,
  node, npm, python, common shell tools) and deny rules for credential files and
  force-pushes. It never uses `bypassPermissions`. A command outside the allowlist is denied
  mid-run, because a headless run cannot answer a prompt. Add your own toolchain with
  `docker compose exec runner` and an edit to `~/.claude/settings.json`; entries you add
  survive restarts.
- The runner sees only `/projects`, the read-only `/host-claude`, and its own volumes. It
  has no Docker socket and no access to the rest of your disk.
- The run store and the workspace are mounted at `/data/agent-runs` and `/data/workspace`,
  outside `~/.claude`. Claude Code treats every `.claude` folder as a protected path and
  refuses the Write tool there in unattended modes, and a run has to write its own
  `progress.json`. The same named volumes are used, so nothing moves when you update.
- The console mounts the store read-only and holds no credentials. It answers only to
  `localhost`, `127.0.0.1` and `[::1]` (plus `ALBERT_CONSOLE_ALLOWED_HOSTS`), which stops
  DNS-rebinding pages from reaching it.

## Building the images

```bash
docker compose build                       # all default services
docker compose build --build-arg ALBERT_WITH_WORLD=false console   # skip the Godot export
ALBERT_WITH_BROWSER=1 docker compose build runner                  # add Playwright Chromium for qa/designer critics
```

The console image builds the Godot world from `world/` in a separate stage. It downloads the
Godot editor (about 70 MB) and only the web export template. `tools/fetch-godot-web-template.py`
reads the template archive with HTTP range requests, so about 10 MB of the 1.35 GB file is
transferred.
