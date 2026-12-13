"""Custom tools for the Albert concierge: the only write paths out of the chat.

Every tool shells out rather than touching the store from Python: send_to_albert goes
through _inbox.mjs (which owns the NTFS write discipline), the board tools go through
_workspace.mjs (which owns the column rules and the file lock), and start_albert_run either
adds a READY card (cards mode) or goes through launch_run.ps1 / launch_run.sh (window mode).
"""

import asyncio
import json
import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from claude_agent_sdk import create_sdk_mcp_server, tool

from config import (
    DISPATCH_MJS,
    DISPATCH_MODE,
    PLAYBOOKS_MJS,
    INBOX_MJS,
    LAUNCH_PS1,
    LAUNCH_SH,
    PROJECTS_DIR,
    STORE_ROOT,
    TERMINAL_STATUSES,
    WORKSPACE_MJS,
    WORKSPACE_ROOT,
    read_index,
    run_entry,
)

MSG_TYPES = {"steer", "question", "info"}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

# Same shape _inbox.mjs enforces. Checked in Python BEFORE any filesystem call,
# because `Path(store) / "\\\\attacker\\share"` DISCARDS the store and yields the UNC
# path verbatim: a bare .is_dir() on it makes Windows open an SMB connection and hand
# the attacker an NTLM handshake. Validating first means a hostile run id never
# reaches the filesystem at all.
RUN_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")

# cmd.exe re-parses the command line when the target resolves to a .cmd/.bat shim,
# which `claude` on Windows is. Quoting alone does not neutralize these, so they are
# stripped from the goal before it is ever passed along.
CMD_METACHARACTERS = re.compile(r'[&|^<>()"\r\n\t%!`$]')


def _safe_run_id(run_id: str) -> bool:
    return bool(run_id) and run_id not in (".", "..") and bool(RUN_ID_RE.match(run_id))


# Card and schedule ids may also hold "@" and ":" (S-1@202612110730); customer and project
# ids are plain folder names.
CARD_ID_RE = re.compile(r"^[A-Za-z0-9._@:-]+$")
CHAT_COLUMNS = {"backlog", "ready", "blocked"}


def _safe_card_id(card_id: str) -> bool:
    return bool(card_id) and card_id not in (".", "..") and bool(CARD_ID_RE.match(card_id))


@dataclass
class SessionState:
    """Per-chat-session state shared between the tools and app.py."""

    chat_session_id: str
    # Runs this session has messaged; app.py starts a reply watcher for each.
    sent_runs: set = field(default_factory=set)


def _text(result_text: str, is_error: bool = False) -> dict:
    out = {"content": [{"type": "text", "text": result_text}]}
    if is_error:
        out["is_error"] = True
    return out


def _run(cmd: list[str], env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=60,
        env=env,
        creationflags=NO_WINDOW,
    )


def _runtime_env() -> dict:
    return {
        **os.environ,
        "ALBERT_STORE_ROOT": str(STORE_ROOT),
        "ALBERT_WORKSPACE_ROOT": str(WORKSPACE_ROOT),
        "ALBERT_PROJECTS_DIR": str(PROJECTS_DIR),
    }


async def _workspace(*argv: str) -> tuple[bool, str]:
    """Run _workspace.mjs with argv as separate entries (never a shell string)."""
    cmd = ["node", str(WORKSPACE_MJS), *argv]
    try:
        proc = await asyncio.to_thread(_run, cmd, _runtime_env())
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"could not run _workspace.mjs: {e}"
    if proc.returncode != 0:
        return False, (proc.stderr.strip() or "failed").splitlines()[0]
    return True, proc.stdout


async def _playbooks(*argv: str) -> tuple[bool, str]:
    """Run _playbooks.mjs the same way as _workspace (argv entries, never a shell string)."""
    cmd = ["node", str(PLAYBOOKS_MJS), *argv]
    try:
        proc = await asyncio.to_thread(_run, cmd, _runtime_env())
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"could not run _playbooks.mjs: {e}"
    if proc.returncode != 0:
        return False, (proc.stderr.strip() or "failed").splitlines()[0]
    return True, proc.stdout


def _ids_ok(customer: str, project: str) -> bool:
    return _safe_run_id(customer) and _safe_run_id(project)


async def _find_project(project_ref: str):
    """Resolve "customer/project" or a project folder to a workspace project dict."""
    ok, out = await _workspace("project", "list")
    if not ok:
        return None, out
    try:
        projects = json.loads(out)
    except ValueError:
        return None, "unreadable project list"
    ref = project_ref.strip().replace("\\", "/").rstrip("/")
    for p in projects:
        if f"{p.get('customer')}/{p.get('id')}" == ref:
            return p, None
    for p in projects:
        path = str(p.get("path") or "").replace("\\", "/").rstrip("/")
        if path and (path == ref or path.split("/")[-1] == ref.split("/")[-1]):
            return p, None
    names = ", ".join(f"{p.get('customer')}/{p.get('id')}" for p in projects) or "none"
    return None, f"no workspace project matches {project_ref!r}; known projects: {names}"


# Which tools each voice in the chat gets. The MCP server for a persona carries only these,
# so a persona cannot reach another's write path even if its prompt is talked around: the
# product owner can only add backlog, and only the project manager can assign, release
# work to READY or create customers and projects.
TOOLSETS = {
    "concierge": [
        "send_to_albert", "start_albert_run", "add_card", "move_card", "add_schedule",
        "pause_schedule", "resume_run", "get_board", "sync_tracker",
    ],
    "product-owner": ["get_board", "add_backlog", "sync_tracker", "ask_you", "record_answers", "list_playbooks"],
    "project-manager": [
        "get_board", "update_card", "move_card", "create_customer", "create_project",
        "list_playbooks", "run_playbook",
    ],
}

# Card history records who planned what; the concierge writes as "chat".
AUTHOR_OF = {"concierge": "chat", "product-owner": "product-owner", "project-manager": "project-manager"}

ROLE_NAMES = ("worker", "designer", "data-scientist", "researcher", "devops", "documenter")
MODEL_TIERS = ("haiku", "sonnet", "opus")
PLAYBOOK_ID_RE = re.compile(r"^PB-\d{1,6}$")
VAR_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,30}$")
HOURS_RE = re.compile(r"^\d{1,2}:\d{2}-\d{1,2}:\d{2}$")
DAYS_RE = re.compile(r"^[0-7](-[0-7])?(,[0-7](-[0-7])?)*$")
TZ_RE = re.compile(r"^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$|^UTC$")


def _arg(value: str) -> str:
    """A free-text value for a --flag: the CLI would read a leading "--" as another flag."""
    value = str(value)
    return " " + value if value.startswith("-") else value


def make_albert_server(state: SessionState, persona: str = "concierge"):
    """Build the in-process MCP server for one voice in one chat session."""
    names = set(TOOLSETS[persona])
    tools = [t for t in make_albert_tools(state, persona) if t.name in names]
    return create_sdk_mcp_server(name="albert", version="2.1.0", tools=tools)


def make_albert_tools(state: SessionState, persona: str = "concierge") -> list:
    """Every chat tool for one session and voice (separate so tests can call them).

    Built per session (not module level) so the tools close over the session id and its
    sent_runs set without any cross-session shared state. `persona` only decides the author
    recorded on cards; make_albert_server decides which tools the voice may call.
    """
    author = AUTHOR_OF.get(persona, "chat")

    @tool(
        "send_to_albert",
        "Queue a message in a run's inbox for the A.L.B.E.R.T. orchestrator. It is read at "
        "the start of the orchestrator's next wake (this can take minutes) and the reply "
        "comes back into this chat. msg_type is one of: steer (change priorities, scope, or "
        "policy; pause or stop), question (needs the orchestrator's judgment), info "
        "(context for future iterations). run_id comes from index.json; the run must not be "
        "in a terminal state.",
        {"run_id": str, "msg_type": str, "text": str},
    )
    async def send_to_albert(args):
        run_id = str(args.get("run_id", "")).strip()
        msg_type = str(args.get("msg_type", "")).strip()
        text = str(args.get("text", "")).strip()
        if msg_type not in MSG_TYPES:
            return _text(f"msg_type must be one of {sorted(MSG_TYPES)}.", is_error=True)
        if not text:
            return _text("text must be non-empty.", is_error=True)
        # Format check BEFORE touching the filesystem: see RUN_ID_RE.
        if not _safe_run_id(run_id):
            return _text(
                "run_id must be a plain run folder name (letters, digits, dot, dash, "
                f"underscore), got: {run_id!r}",
                is_error=True,
            )
        if not (STORE_ROOT / run_id).is_dir():
            return _text(f"run folder does not exist: {run_id}", is_error=True)

        entry = run_entry(run_id)
        status = (entry or {}).get("status")
        if status in TERMINAL_STATUSES:
            return _text(
                f"Refusing to send: run {run_id} is {status}. Nothing will ever drain its "
                "inbox. Start a new run instead, or resume this one first.",
                is_error=True,
            )

        env = {**os.environ, "ALBERT_STORE_ROOT": str(STORE_ROOT)}
        cmd = [
            "node",
            str(INBOX_MJS),
            "write",
            run_id,
            "--type",
            msg_type,
            "--text",
            text,
            "--from",
            "user",
            "--session",
            state.chat_session_id,
        ]
        try:
            proc = await asyncio.to_thread(_run, cmd, env)
        except (OSError, subprocess.TimeoutExpired) as e:
            return _text(f"could not run _inbox.mjs: {e}", is_error=True)
        if proc.returncode != 0:
            return _text(f"_inbox.mjs write failed: {proc.stderr.strip()}", is_error=True)

        state.sent_runs.add(run_id)
        message_id = proc.stdout.strip()
        note = ""
        if status == "checkpoint":
            note = (
                " Note: this run is paused at a checkpoint; the message is read when the "
                "run is resumed."
            )
        return _text(
            f"Queued {msg_type} {message_id} in {run_id}'s inbox. A.L.B.E.R.T. reads it at "
            f"the start of its next wake and the reply appears here.{note}"
        )

    @tool(
        "start_albert_run",
        "Launch a new /albert run in a project directory. Opens a separate console window "
        "that keeps running after this chat closes. project_path is absolute or relative "
        "to the projects directory. Only call this after the user confirmed the exact goal "
        "and project.",
        {"project_path": str, "goal": str},
    )
    async def start_albert_run(args):
        raw_path = str(args.get("project_path", "")).strip()
        goal = str(args.get("goal", "")).strip()
        if not raw_path or not goal:
            return _text("project_path and goal are both required.", is_error=True)

        if DISPATCH_MODE == "cards":
            project, err = await _find_project(raw_path)
            if not project:
                return _text(err, is_error=True)
            title = re.sub(r"\s+", " ", goal)[:80]
            payload = json.dumps({"title": title, "goal": goal, "column": "ready", "note": "started from chat"})
            ok, out = await _workspace(
                "card", "add", project["customer"], project["id"], "--json", payload, "--by", "chat"
            )
            if not ok:
                return _text(f"could not add the card: {out}", is_error=True)
            card = json.loads(out)
            return _text(
                f"Added card {card.get('id')} to READY on {project['customer']}/{project['id']}. "
                "The dispatcher launches it on its next tick (about a minute) if a slot is free "
                "and the customer's allowed hours permit. Watch it on the BOARD tab at "
                "http://127.0.0.1:4400."
            )

        # Reject UNC before any filesystem call: resolve()/is_dir() on \\host\share
        # opens an SMB connection and leaks an NTLM handshake to that host.
        if raw_path.startswith("\\\\") or raw_path.startswith("//"):
            return _text("project_path must be a local path, not a UNC share.", is_error=True)

        project = Path(raw_path)
        if not project.is_absolute():
            project = PROJECTS_DIR / raw_path
        try:
            project = project.resolve(strict=True)
        except OSError:
            return _text(f"project directory not found: {raw_path}", is_error=True)
        if not project.is_dir():
            return _text(f"not a directory: {project}", is_error=True)
        try:
            project.relative_to(PROJECTS_DIR.resolve())
        except ValueError:
            return _text(
                f"project must be under {PROJECTS_DIR}, got: {project}", is_error=True
            )

        index = read_index() or {}
        active = index.get("active_run_id")
        active_entry = run_entry(active) if active else None
        if active_entry and active_entry.get("status") == "running":
            return _text(
                f"Refusing to launch: run {active} is already running. One active run at a "
                "time; steer or stop it first via send_to_albert.",
                is_error=True,
            )

        # The goal ends up on a command line whose target is an npm .cmd shim, so
        # cmd.exe gets a second crack at parsing it. Collapse whitespace, then drop
        # every character that shim could act on (see CMD_METACHARACTERS); quoting
        # alone is not a sufficient defense across that boundary.
        goal = CMD_METACHARACTERS.sub(" ", re.sub(r"\s+", " ", goal)).strip()
        if not goal:
            return _text("goal became empty after removing unsafe characters.", is_error=True)
        prompt = f"/loop /albert {goal}"
        if os.name == "nt":
            cmd = [
                "powershell",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(LAUNCH_PS1),
                "-Project",
                str(project),
                "-Prompt",
                prompt,
            ]
        else:
            cmd = ["bash", str(LAUNCH_SH), str(project), prompt]
        try:
            proc = await asyncio.to_thread(_run, cmd)
        except (OSError, subprocess.TimeoutExpired) as e:
            return _text(f"could not launch the run: {e}", is_error=True)
        if proc.returncode != 0:
            return _text(f"launch failed: {proc.stderr.strip()}", is_error=True)

        return _text(
            f"Launched /albert in a new console window for {project.name} with goal: "
            f"{goal}. It registers itself in the run store shortly; watch it live at "
            "http://127.0.0.1:4400."
        )

    @tool(
        "add_card",
        "Add a card to a project's Kanban board. customer and project are workspace ids "
        "(see workspace.json). column is backlog (default, parked) or ready (the dispatcher "
        "will launch it). Only call after the user confirmed title, goal and column.",
        {"customer": str, "project": str, "title": str, "goal": str, "column": str},
    )
    async def add_card(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        title = str(args.get("title", "")).strip()
        goal = str(args.get("goal", "")).strip()
        column = str(args.get("column", "") or "backlog").strip()
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain workspace ids.", is_error=True)
        if not title:
            return _text("title is required.", is_error=True)
        if column not in ("backlog", "ready"):
            return _text("column must be backlog or ready.", is_error=True)
        payload = json.dumps({"title": title, "goal": goal or title, "column": column})
        ok, out = await _workspace("card", "add", customer, project, "--json", payload, "--by", "chat")
        if not ok:
            return _text(f"could not add the card: {out}", is_error=True)
        card = json.loads(out)
        return _text(f"Added {card.get('id')} to {column.upper()} on {customer}/{project}.")

    @tool(
        "move_card",
        "Move a card between backlog, ready and blocked, or reopen a done card by moving it "
        "to ready with a note saying what is still missing. The dispatcher owns every other "
        "column. Only call after the user asked for this move.",
        {"customer": str, "project": str, "card_id": str, "to": str, "note": str},
    )
    async def move_card(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        card_id = str(args.get("card_id", "")).strip()
        to = str(args.get("to", "")).strip()
        note = str(args.get("note", "")).strip()
        if not _ids_ok(customer, project) or not _safe_card_id(card_id):
            return _text("customer, project and card_id must be plain ids.", is_error=True)
        if to not in CHAT_COLUMNS:
            return _text(f"to must be one of {sorted(CHAT_COLUMNS)}.", is_error=True)
        argv = ["card", "move", customer, project, card_id, to, "--by", author]
        if note:
            # "--note" takes the next argv entry verbatim; a leading dash would read as a flag.
            argv += ["--note", note if not note.startswith("-") else " " + note]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not move the card: {out}", is_error=True)
        return _text(f"Moved {card_id} to {to.upper()} on {customer}/{project}.")

    @tool(
        "add_schedule",
        "Add a recurring card: every time the cron expression fires, a fresh READY card with "
        "this title and goal appears on the board. cron is 5 fields in the customer's time "
        "zone, at most hourly (e.g. '30 7 * * 1-5' is 07:30 on weekdays). Only call after the "
        "user confirmed cron, title and goal.",
        {"customer": str, "project": str, "cron": str, "title": str, "goal": str},
    )
    async def add_schedule(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        cron = str(args.get("cron", "")).strip()
        title = str(args.get("title", "")).strip()
        goal = str(args.get("goal", "")).strip()
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain workspace ids.", is_error=True)
        if not cron or not title:
            return _text("cron and title are required.", is_error=True)
        payload = json.dumps({"cron": cron, "title": title, "goal": goal or title})
        ok, out = await _workspace("schedule", "add", customer, project, "--json", payload)
        if not ok:
            return _text(f"could not add the schedule: {out}", is_error=True)
        sched = json.loads(out)
        return _text(f"Added schedule {sched.get('id')} ({cron}) on {customer}/{project}.")

    @tool(
        "pause_schedule",
        "Pause or resume a recurring card schedule. action is pause or resume.",
        {"customer": str, "project": str, "schedule_id": str, "action": str},
    )
    async def pause_schedule(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        sid = str(args.get("schedule_id", "")).strip()
        action = str(args.get("action", "") or "pause").strip()
        if not _ids_ok(customer, project) or not _safe_card_id(sid):
            return _text("customer, project and schedule_id must be plain ids.", is_error=True)
        if action not in ("pause", "resume"):
            return _text("action must be pause or resume.", is_error=True)
        argv = ["schedule", action, customer, project, sid]
        if action == "pause":
            argv += ["--reason", "paused from chat"]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not {action} the schedule: {out}", is_error=True)
        return _text(f"Schedule {sid} on {customer}/{project} is now {action}d.")

    @tool(
        "resume_run",
        "Resume a run that is paused at a checkpoint (its card is in NEEDS YOU) once the "
        "user has answered its ask. Send the answer with send_to_albert first, then resume. "
        "The dispatcher wakes it on its next tick.",
        {"run_id": str},
    )
    async def resume_run(args):
        run_id = str(args.get("run_id", "")).strip()
        if not _safe_run_id(run_id):
            return _text("run_id must be a plain run folder name.", is_error=True)
        entry = run_entry(run_id)
        status = (entry or {}).get("status")
        if status not in ("checkpoint", "stopped", "stuck"):
            return _text(f"run {run_id} is {status or 'unknown'}; only a paused run can be resumed.", is_error=True)
        try:
            proc = await asyncio.to_thread(_run, ["node", str(DISPATCH_MJS), "resume", run_id], _runtime_env())
        except (OSError, subprocess.TimeoutExpired) as e:
            return _text(f"could not run _dispatch.mjs: {e}", is_error=True)
        if proc.returncode != 0:
            return _text(f"resume failed: {proc.stderr.strip()}", is_error=True)
        return _text(f"{run_id} resumes on the dispatcher's next tick.")

    @tool(
        "get_board",
        "Read one project for planning: the customer's time zone, allowed hours and weekly "
        "token budget, the project's allowed_roles, model_cap and WIP limit, and every card "
        "with its column, role, model, priority, depends_on and what it is still waiting on. "
        "customer and project are workspace ids; call with both empty to list the projects.",
        {"customer": str, "project": str},
    )
    async def get_board(args):
        customer = str(args.get("customer", "") or "").strip()
        project = str(args.get("project", "") or "").strip()
        if not customer and not project:
            ok, out = await _workspace("project", "list")
            if not ok:
                return _text(f"could not list projects: {out}", is_error=True)
            projects = json.loads(out)
            if not projects:
                return _text("The workspace has no projects yet. The project manager can create a customer and a project.")
            return _text(json.dumps([{"customer": p.get("customer"), "project": p.get("id"), "name": p.get("name"), "path": p.get("path")} for p in projects], indent=1))
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain workspace ids.", is_error=True)
        ok, out = await _workspace("project", "brief", customer, project)
        if not ok:
            return _text(f"could not read {customer}/{project}: {out}", is_error=True)
        return _text(out)

    @tool(
        "add_backlog",
        "Add several cards to a project's BACKLOG at once (at most 15). Each card needs a "
        "title and a goal; success_criteria is a bullet list of checks, priority 1 (urgent) to "
        "5 (someday), labels are area words. Cards land unassigned in BACKLOG; the project "
        "manager assigns and releases them.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "project": {"type": "string"},
                "cards": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 15,
                    "items": {
                        "type": "object",
                        "properties": {
                            "title": {"type": "string"},
                            "goal": {"type": "string"},
                            "success_criteria": {"type": "string"},
                            "priority": {"type": "integer", "minimum": 1, "maximum": 5},
                            "labels": {"type": "array", "items": {"type": "string"}, "maxItems": 3},
                        },
                        "required": ["title", "goal"],
                    },
                },
            },
            "required": ["customer", "project", "cards"],
        },
    )
    async def add_backlog(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        cards = args.get("cards") or []
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain workspace ids.", is_error=True)
        if not isinstance(cards, list) or not cards:
            return _text("cards must be a non-empty list.", is_error=True)
        if len(cards) > 15:
            return _text("at most 15 cards per call; split the backlog.", is_error=True)
        added, failed = [], []
        for raw in cards:
            if not isinstance(raw, dict) or not str(raw.get("title", "")).strip():
                failed.append("(a card without a title)")
                continue
            # Only backlog fields: roles, models, dependencies and policy are not the
            # product owner's to set, whatever the model put in the object.
            payload = {
                "title": str(raw.get("title")).strip()[:120],
                "goal": str(raw.get("goal") or raw.get("title")).strip(),
                "success_criteria": str(raw.get("success_criteria") or "").strip(),
                "priority": raw.get("priority") or 3,
                "labels": [str(x)[:24] for x in (raw.get("labels") or [])][:3],
                "column": "backlog",
            }
            ok, out = await _workspace("card", "add", customer, project, "--json", json.dumps(payload), "--by", author)
            if ok:
                card = json.loads(out)
                added.append(f"{card.get('id')} (P{card.get('priority')}) {card.get('title')}")
            else:
                failed.append(f"{payload['title']}: {out}")
        lines = [f"Added {len(added)} card(s) to BACKLOG on {customer}/{project}:"] + [f"- {a}" for a in added]
        if failed:
            lines += ["Not added:"] + [f"- {f}" for f in failed]
        return _text("\n".join(lines), is_error=not added)

    @tool(
        "ask_you",
        "Give the person a todo with your questions instead of guessing: a card in NEEDS YOU, "
        "shown on Home, the board and the office, and emailed when notifications are on. Use "
        "it when they ask you to ask them first, or when the request is too vague to plan. "
        "title names the todo; orientation says what you would do and why (two to five "
        "sentences), so they can just say go; each question has q, why it matters, up to 5 "
        "options and your suggested answer. At most 8 questions; about lists cards it concerns.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "project": {"type": "string"},
                "title": {"type": "string"},
                "orientation": {"type": "string"},
                "request": {"type": "string"},
                "about": {"type": "array", "items": {"type": "string"}},
                "questions": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 8,
                    "items": {
                        "type": "object",
                        "properties": {
                            "q": {"type": "string"},
                            "why": {"type": "string"},
                            "options": {"type": "array", "items": {"type": "string"}, "maxItems": 5},
                            "suggested": {"type": "string"},
                        },
                        "required": ["q"],
                    },
                },
            },
            "required": ["customer", "project", "questions"],
        },
    )
    async def ask_you(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain workspace ids.", is_error=True)
        questions = args.get("questions") or []
        if not isinstance(questions, list) or not questions:
            return _text("questions must be a non-empty list.", is_error=True)
        about = [str(a).strip() for a in (args.get("about") or []) if str(a).strip()]
        if not all(_safe_card_id(a) for a in about):
            return _text("about must list plain card ids.", is_error=True)
        payload = {
            "title": str(args.get("title") or "Questions from the Product Owner")[:120],
            "orientation": str(args.get("orientation") or "")[:1500],
            "request": str(args.get("request") or "")[:4000],
            "about": about,
            "questions": [
                {
                    "q": str(q.get("q", "")).strip(),
                    "why": str(q.get("why") or "").strip(),
                    "options": [str(o)[:120] for o in (q.get("options") or [])][:5],
                    "suggested": str(q.get("suggested") or "").strip(),
                }
                for q in questions[:8] if isinstance(q, dict) and str(q.get("q", "")).strip()
            ],
        }
        ok, out = await _workspace("card", "ask", customer, project, "--json", json.dumps(payload), "--by", author)
        if not ok:
            return _text(f"could not add the todo: {out}", is_error=True)
        card = json.loads(out)
        lines = [f"{card.get('id')} is a todo for the person in NEEDS YOU on {customer}/{project}:"]
        lines += [f"{i + 1}. {q.get('q')}" for i, q in enumerate(card.get("questions") or [])]
        lines.append("They can answer here, on Home or the board, or by email; record answers given here with record_answers.")
        return _text("\n".join(lines))

    @tool(
        "record_answers",
        "Record the person's answers to one of your todos (a questions card) when they answer "
        "in this chat, so the board shows them and the todo closes. answers maps question ids "
        "(Q1, Q2, ...) to their answer; finish true takes your own suggestion for every "
        "question they left out. Then write the backlog with add_backlog.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "project": {"type": "string"},
                "card_id": {"type": "string"},
                "answers": {"type": "object", "additionalProperties": {"type": "string"}},
                "finish": {"type": "boolean"},
            },
            "required": ["customer", "project", "card_id"],
        },
    )
    async def record_answers(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        card_id = str(args.get("card_id", "")).strip()
        if not _ids_ok(customer, project) or not _safe_card_id(card_id):
            return _text("customer, project and card_id must be plain ids.", is_error=True)
        raw = args.get("answers") or {}
        if not isinstance(raw, dict):
            return _text("answers must map question ids (Q1, Q2) to answers.", is_error=True)
        answers = {str(k).strip().upper(): str(v).strip() for k, v in raw.items() if re.match(r"^Q?\d{1,2}$", str(k).strip(), re.I) and str(v).strip()}
        answers = {(k if k.startswith("Q") else f"Q{k}"): v for k, v in answers.items()}
        argv = ["card", "answer", customer, project, card_id, "--json", json.dumps(answers)]
        if args.get("finish"):
            argv += ["--finish", "true"]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not record the answers on {card_id}: {out}", is_error=True)
        res = json.loads(out)
        card = res.get("card") or {}
        still = [q for q in card.get("questions") or [] if q.get("answer") is None]
        if res.get("complete"):
            return _text(f"{card_id} is answered and closed. Write the backlog from the answers now.")
        return _text(f"{len(still)} question(s) still open on {card_id}: " + "; ".join(f"{q.get('id')} {q.get('q')}" for q in still))

    @tool(
        "update_card",
        "Assign and order a card in BACKLOG, READY or BLOCKED. role is one of worker, "
        "designer, data-scientist, researcher, devops (must be in the project's "
        "allowed_roles), or 'none' to unassign. model is haiku, sonnet or opus (at most the "
        "project's model_cap). priority 1 to 5. depends_on lists card ids that must be DONE "
        "first; an empty list clears it. Only the fields you pass change; note explains why.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "project": {"type": "string"},
                "card_id": {"type": "string"},
                "role": {"type": "string"},
                "model": {"type": "string"},
                "priority": {"type": "integer", "minimum": 1, "maximum": 5},
                "depends_on": {"type": "array", "items": {"type": "string"}},
                "title": {"type": "string"},
                "success_criteria": {"type": "string"},
                "note": {"type": "string"},
            },
            "required": ["customer", "project", "card_id"],
        },
    )
    async def update_card(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        card_id = str(args.get("card_id", "")).strip()
        if not _ids_ok(customer, project) or not _safe_card_id(card_id):
            return _text("customer, project and card_id must be plain ids.", is_error=True)
        patch = {}
        if args.get("role") not in (None, ""):
            role = str(args["role"]).strip()
            if role.lower() in ("none", "unassigned", "null"):
                patch["role"] = None
            elif role in ROLE_NAMES:
                patch["role"] = role
            else:
                return _text(f"role must be one of {', '.join(ROLE_NAMES)} or none.", is_error=True)
        if args.get("model") not in (None, ""):
            model = str(args["model"]).strip()
            if model not in MODEL_TIERS:
                return _text(f"model must be one of {', '.join(MODEL_TIERS)}.", is_error=True)
            patch["model"] = model
        if args.get("priority") is not None:
            patch["priority"] = int(args["priority"])
        if args.get("depends_on") is not None:
            deps = [str(d).strip() for d in (args.get("depends_on") or []) if str(d).strip()]
            if not all(_safe_card_id(d) for d in deps):
                return _text("depends_on must list plain card ids.", is_error=True)
            patch["depends_on"] = deps
        for key in ("title", "success_criteria"):
            if args.get(key):
                patch[key] = str(args[key]).strip()
        if not patch:
            return _text("nothing to change: pass role, model, priority, depends_on, title or success_criteria.", is_error=True)
        argv = ["card", "update", customer, project, card_id, "--json", json.dumps(patch), "--by", author]
        note = str(args.get("note", "") or "").strip()
        if note:
            argv += ["--note", _arg(note)]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not update {card_id}: {out}", is_error=True)
        card = json.loads(out)
        after = ", ".join(card.get("depends_on") or []) or "nothing"
        return _text(
            f"{card_id} on {customer}/{project}: role {card.get('role') or 'unassigned'}, "
            f"model {card.get('model') or 'default'}, priority {card.get('priority')}, after {after}."
        )

    @tool(
        "create_customer",
        "Create (or update) a customer. id is a short lowercase word. timezone is an IANA "
        "name like Europe/Lisbon. allowed_hours like 08:00-20:00 and days like 1-5 limit when "
        "the dispatcher may start runs (leave both empty for any time). week_tokens caps the "
        "customer's tokens per ISO week (0 for no cap). Only call after the person confirmed.",
        {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "name": {"type": "string"},
                "timezone": {"type": "string"},
                "allowed_hours": {"type": "string"},
                "days": {"type": "string"},
                "week_tokens": {"type": "integer", "minimum": 0},
                "conventions": {"type": "string"},
            },
            "required": ["id", "name"],
        },
    )
    async def create_customer(args):
        cid = str(args.get("id", "")).strip()
        if not re.match(r"^[a-z0-9][a-z0-9-]{0,39}$", cid):
            return _text("id must be a short lowercase word (letters, digits, dashes).", is_error=True)
        argv = ["customer", "add", cid, "--name", _arg(str(args.get("name") or cid).strip()[:80])]
        tz = str(args.get("timezone", "") or "").strip()
        if tz:
            if not TZ_RE.match(tz):
                return _text("timezone must be an IANA name such as Europe/Lisbon, or UTC.", is_error=True)
            argv += ["--timezone", tz]
        hours = str(args.get("allowed_hours", "") or "").strip()
        days = str(args.get("days", "") or "").strip()
        if hours:
            if not HOURS_RE.match(hours):
                return _text("allowed_hours must look like 08:00-20:00.", is_error=True)
            argv += ["--allowed-hours", hours]
            if days:
                if not DAYS_RE.match(days):
                    return _text("days must look like 1-5 (Monday to Friday) or 1,3,5.", is_error=True)
                argv += ["--days", days]
        if args.get("week_tokens"):
            argv += ["--week-tokens", str(int(args["week_tokens"]))]
        conventions = str(args.get("conventions", "") or "").strip()
        if conventions:
            argv += ["--conventions", _arg(conventions[:2000])]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not create the customer: {out}", is_error=True)
        c = json.loads(out)
        return _text(f"Customer {c.get('id')} ({c.get('name')}) is set up, time zone {c.get('timezone')}.")

    @tool(
        "sync_tracker",
        "Ask the runner to import new GitHub issues or ClickUp tasks into a project's backlog "
        "now, and report card progress back to them. Only works for a project whose GitHub or "
        "ClickUp sync is switched on in the console. Imported cards appear in BACKLOG with ids "
        "GH-<number> or CU-<task id>; read them with get_board on the next turn.",
        {"customer": str, "project": str},
    )
    async def sync_tracker(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain ids.", is_error=True)
        ok, out = await _workspace("integration", "get", customer, project)
        if not ok:
            return _text(f"could not read the project's integrations: {out}", is_error=True)
        try:
            integ = json.loads(out)
        except ValueError:
            return _text("unreadable integrations.", is_error=True)
        on = [k for k in ("github", "clickup") if (integ.get(k) or {}).get("enabled")]
        if not on:
            return _text(f"{customer}/{project} has no GitHub or ClickUp sync switched on. Turn it on in the console's board (connect GitHub / ClickUp).", is_error=True)
        ok, out = await _workspace("integration", "sync", customer, project)
        if not ok:
            return _text(f"could not request a sync: {out}", is_error=True)
        return _text(f"Asked the runner to sync {customer}/{project} with {' and '.join(on)} on its next tick (within a minute).")

    @tool(
        "create_project",
        "Create a project under a customer. path is the project's folder: a name under the "
        f"projects folder ({PROJECTS_DIR}) or an absolute path inside it, and it must exist. "
        "allowed_roles limits which agents may work on it (default: all five); model_cap "
        "caps the tier. Only call after the person confirmed.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "id": {"type": "string"},
                "path": {"type": "string"},
                "name": {"type": "string"},
                "base_branch": {"type": "string"},
                "allowed_roles": {"type": "array", "items": {"type": "string"}},
                "model_cap": {"type": "string"},
            },
            "required": ["customer", "id", "path"],
        },
    )
    async def create_project(args):
        customer = str(args.get("customer", "")).strip()
        pid = str(args.get("id", "")).strip()
        raw_path = str(args.get("path", "")).strip()
        if not _safe_run_id(customer) or not re.match(r"^[a-z0-9][a-z0-9-]{0,39}$", pid):
            return _text("customer must be a workspace id and id a short lowercase word.", is_error=True)
        # Same containment as window-mode launches: a project is a folder under the
        # projects root, so a chat cannot point the runner at ~/.ssh or a UNC share.
        if not raw_path or raw_path.startswith("\\\\") or raw_path.startswith("//"):
            return _text("path must be a local folder under the projects folder.", is_error=True)
        folder = Path(raw_path)
        if not folder.is_absolute():
            folder = PROJECTS_DIR / raw_path
        try:
            folder = folder.resolve(strict=True)
            rel = folder.relative_to(PROJECTS_DIR.resolve())
        except (OSError, ValueError):
            return _text(f"{raw_path} is not an existing folder under {PROJECTS_DIR}.", is_error=True)
        if not folder.is_dir() or not rel.parts:
            return _text(f"{raw_path} is not a project folder under {PROJECTS_DIR}.", is_error=True)
        argv = ["project", "add", customer, pid, "--path", rel.as_posix()]
        if args.get("name"):
            argv += ["--name", _arg(str(args["name"]).strip()[:80])]
        branch = str(args.get("base_branch", "") or "").strip()
        if branch:
            if not re.match(r"^[A-Za-z0-9._/-]{1,100}$", branch) or branch.startswith("-"):
                return _text("base_branch must be a plain branch name.", is_error=True)
            argv += ["--base-branch", branch]
        roles_patch = {}
        if args.get("allowed_roles"):
            roles = [str(r).strip() for r in args["allowed_roles"]]
            bad = [r for r in roles if r not in ROLE_NAMES]
            if bad or not roles:
                return _text(f"allowed_roles must come from {', '.join(ROLE_NAMES)}.", is_error=True)
            roles_patch["allowed_roles"] = roles
        if args.get("model_cap"):
            if args["model_cap"] not in MODEL_TIERS:
                return _text(f"model_cap must be one of {', '.join(MODEL_TIERS)}.", is_error=True)
            roles_patch["model_cap"] = args["model_cap"]
        ok, out = await _workspace(*argv)
        if not ok:
            return _text(f"could not create the project: {out}", is_error=True)
        if roles_patch:
            ok, rout = await _workspace("roles", "set", customer, pid, "--json", json.dumps(roles_patch))
            if not ok:
                return _text(f"project created, but its roles were not set: {rout}", is_error=True)
        return _text(f"Project {customer}/{pid} is set up on {rel.as_posix()}. Its board is empty and ready for a backlog.")


    # Playbooks are reviewed card templates. The chat may list them and start an active one,
    # never write one: a template changes what every later card says, so creating, keeping and
    # editing stay with the person in CONFIG > PLAYBOOKS.
    @tool(
        "list_playbooks",
        "List a project's playbooks (saved card templates): id, name, status (active, proposed, "
        "dismissed, archived), role, how often it ran and its schedule. Check here before "
        "writing a card by hand: an active playbook for the same request gives a reviewed card.",
        {
            "type": "object",
            "properties": {"customer": {"type": "string"}, "project": {"type": "string"}},
            "required": ["customer", "project"],
        },
    )
    async def list_playbooks(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        if not _ids_ok(customer, project):
            return _text("customer and project must be plain ids.", is_error=True)
        ok, out = await _playbooks("list", customer, project)
        if not ok:
            return _text(f"could not read the playbooks: {out}", is_error=True)
        try:
            items = json.loads(out)
        except ValueError:
            return _text("unreadable playbook list.", is_error=True)
        if not items:
            return _text(f"{customer}/{project} has no playbooks. Starters and new ones are added in CONFIG > PLAYBOOKS.")
        lines = []
        for pb in items:
            sched = pb.get("schedule") or {}
            when = f", schedule {sched.get('cron')}" + ("" if sched.get("enabled") else " (off)") if sched.get("cron") else ""
            lines.append(f"{pb.get('id')} {pb.get('name')!r}: {pb.get('status')}, role {pb.get('role') or 'worker'}, ran {pb.get('runs') or 0}x{when}")
        ok, detail = True, []
        for pb in items:
            if pb.get("status") != "active":
                continue
            ok, shown = await _playbooks("show", customer, project, pb["id"])
            if not ok:
                continue
            try:
                full = json.loads(shown)
            except ValueError:
                continue
            names = [f"{v.get('name')}" + ("*" if v.get("required") else "") + (f"={v.get('default')}" if v.get("default") not in (None, "") else "") for v in full.get("variables") or []]
            if names:
                detail.append(f"{pb['id']} values: {', '.join(names)} (* required)")
        return _text("\n".join(lines + detail))

    @tool(
        "run_playbook",
        "Add a card from an active playbook. values fills the playbook's {{variables}}; "
        "column is backlog (default) or ready. Use ready only when the person said to start. "
        "Proposed playbooks cannot run until the person keeps them.",
        {
            "type": "object",
            "properties": {
                "customer": {"type": "string"},
                "project": {"type": "string"},
                "playbook_id": {"type": "string"},
                "values": {"type": "object", "additionalProperties": {"type": "string"}},
                "column": {"type": "string", "enum": ["backlog", "ready"]},
            },
            "required": ["customer", "project", "playbook_id"],
        },
    )
    async def run_playbook(args):
        customer = str(args.get("customer", "")).strip()
        project = str(args.get("project", "")).strip()
        pb_id = str(args.get("playbook_id", "")).strip().upper()
        if not _ids_ok(customer, project) or not PLAYBOOK_ID_RE.match(pb_id):
            return _text("customer and project must be plain ids and playbook_id like PB-3.", is_error=True)
        column = str(args.get("column") or "backlog").strip()
        if column not in ("backlog", "ready"):
            return _text("column must be backlog or ready.", is_error=True)
        argv = ["run", customer, project, pb_id, "--column", column, "--by", author]
        for name, value in (args.get("values") or {}).items():
            name = str(name).strip()
            if not VAR_NAME_RE.match(name):
                return _text(f"{name!r} is not a playbook value name.", is_error=True)
            argv += [f"--var-{name}", _arg(str(value))]
        ok, out = await _playbooks(*argv)
        if not ok:
            return _text(f"could not run {pb_id}: {out}", is_error=True)
        card = json.loads(out)
        return _text(f"{pb_id} added {card.get('id')} {card.get('title')!r} to {column.upper()} on {customer}/{project} for {card.get('role') or 'worker'}.")

    return [
        send_to_albert,
        start_albert_run,
        add_card,
        move_card,
        add_schedule,
        pause_schedule,
        resume_run,
        get_board,
        add_backlog,
        update_card,
        create_customer,
        create_project,
        list_playbooks,
        run_playbook,
        sync_tracker,
        ask_you,
        record_answers,
    ]
