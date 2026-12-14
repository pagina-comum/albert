"""Shared paths and store helpers for Albert Chat.

Env overrides (all optional, mainly for tests against demo data):
  ALBERT_STORE_ROOT    run store root (default: the installer's %LOCALAPPDATA%\\Albert\\agent-runs
                       when it exists, else the pre-3.1 %USERPROFILE%\\.claude\\agent-runs)
  ALBERT_PROJECTS_DIR  where start_albert_run may launch runs (default: parent of this repo,
                       matching install.ps1's ProjectsDir default)
  ALBERT_INBOX_MJS     path to _inbox.mjs (default: the installed copy in the store dir,
                       falling back to the repo copy)
  ALBERT_WORKSPACE_ROOT  customers, projects and boards (default: ~/.claude/albert-workspace)
  ALBERT_AGENTS_DIR      the roster, for the product team's persona prompts (default: harness/agents)
  ALBERT_DISPATCH_MODE   how start_albert_run starts work:
                         "cards"  - put a READY card on the project's board; the dispatcher
                                    (the Docker runner or `node _dispatch.mjs run`) launches it
                         "window" - open a visible Claude Code window (Windows) or a detached
                                    tmux session (Linux, macOS), the 1.x behaviour
                       Default: "cards" when a workspace exists, else "window".
"""

import json
import os
from pathlib import Path

CHAT_DIR = Path(__file__).resolve().parent
REPO_ROOT = CHAT_DIR.parent

CLAUDE_DIR = Path.home() / ".claude"


def _default_store_root() -> Path:
    """The installer keeps the store outside .claude (a protected path for Claude Code)."""
    local = os.environ.get("LOCALAPPDATA")
    if os.name == "nt" and local and (Path(local) / "Albert" / "agent-runs").is_dir():
        return Path(local) / "Albert" / "agent-runs"
    return CLAUDE_DIR / "agent-runs"


STORE_ROOT = Path(os.environ.get("ALBERT_STORE_ROOT") or _default_store_root())
PROJECTS_DIR = Path(os.environ.get("ALBERT_PROJECTS_DIR") or REPO_ROOT.parent)

INBOX_MJS = Path(os.environ.get("ALBERT_INBOX_MJS") or STORE_ROOT / "_inbox.mjs")
if not INBOX_MJS.exists():
    _repo_copy = REPO_ROOT / "harness" / "runtime" / "_inbox.mjs"
    if _repo_copy.exists():
        INBOX_MJS = _repo_copy

WORKSPACE_ROOT = Path(
    os.environ.get("ALBERT_WORKSPACE_ROOT") or CLAUDE_DIR / "albert-workspace"
)


def _runtime_module(name):
    """Installed copy in the store dir first, then the repo copy (same rule as _inbox.mjs)."""
    installed = STORE_ROOT / name
    return installed if installed.exists() else REPO_ROOT / "harness" / "runtime" / name


WORKSPACE_MJS = _runtime_module("_workspace.mjs")
DISPATCH_MJS = _runtime_module("_dispatch.mjs")
PLAYBOOKS_MJS = _runtime_module("_playbooks.mjs")
DISPATCH_MODE = os.environ.get("ALBERT_DISPATCH_MODE") or (
    "cards" if (WORKSPACE_ROOT / "workspace.json").exists() else "window"
)

# The product team's personas live with the rest of the roster, so the chat and the console's
# fleet agree on who they are. Docker copies harness/agents next to chat/.
AGENTS_DIR = Path(os.environ.get("ALBERT_AGENTS_DIR") or REPO_ROOT / "harness" / "agents")

LAUNCH_PS1 = CHAT_DIR / "launch_run.ps1"
LAUNCH_SH = CHAT_DIR / "launch_run.sh"
SYSTEM_PROMPT_PATH = CHAT_DIR / "system_prompt.md"

# A message sent to a run in one of these states would sit in the inbox forever:
# nothing will ever wake up to drain it.
TERMINAL_STATUSES = {"done", "stopped", "budget_exhausted", "converged", "stuck", "failed"}


def read_index():
    """Parse index.json; None if missing or unreadable. utf-8-sig tolerates BOM writers."""
    try:
        return json.loads((STORE_ROOT / "index.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None


def run_entry(run_id):
    """The registry entry for run_id, or None if unregistered."""
    index = read_index() or {}
    for entry in index.get("runs") or []:
        if isinstance(entry, dict) and entry.get("id") == run_id:
            return entry
    return None
