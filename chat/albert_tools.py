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


def make_albert_server(state: SessionState):
    """Build the in-process MCP server for one chat session."""
    return create_sdk_mcp_server(name="albert", version="2.0.0", tools=make_albert_tools(state))


def make_albert_tools(state: SessionState) -> list:
    """The concierge's tools for one chat session (separate so tests can call them).

    Built per session (not module level) so the tools close over the session id and its
    sent_runs set without any cross-session shared state.
    """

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
        argv = ["card", "move", customer, project, card_id, to, "--by", "chat"]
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

    return [
        send_to_albert,
        start_albert_run,
        add_card,
        move_card,
        add_schedule,
        pause_schedule,
        resume_run,
    ]
