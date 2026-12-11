"""Tests for the concierge's board tools in cards mode, against a throwaway workspace.

    python -m unittest chat/test_albert_tools.py      (from the repo root, with the chat venv)

Skipped when claude_agent_sdk is not installed, so the repo's Node-only CI stays green.
Every tool shells out to the real runtime modules, so this also checks the Python to Node
contract (argv shapes, --json, column rules) end to end.
"""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNTIME = HERE.parent / "harness" / "runtime"
TMP = Path(tempfile.mkdtemp(prefix="albert-chat-test-"))
os.environ.update(
    {
        "ALBERT_STORE_ROOT": str(TMP / "agent-runs"),
        "ALBERT_WORKSPACE_ROOT": str(TMP / "workspace"),
        "ALBERT_PROJECTS_DIR": str(TMP / "projects"),
        "ALBERT_DISPATCH_MODE": "cards",
    }
)
(TMP / "agent-runs").mkdir(parents=True)
(TMP / "projects" / "shop").mkdir(parents=True)
sys.path.insert(0, str(HERE))

try:
    import albert_tools  # noqa: E402
except ImportError:  # claude_agent_sdk missing
    albert_tools = None


def ws(*argv):
    out = subprocess.run(
        ["node", str(RUNTIME / "_workspace.mjs"), *argv], capture_output=True, text=True, check=True
    )
    return json.loads(out.stdout) if out.stdout.strip().startswith(("{", "[")) else out.stdout


@unittest.skipIf(albert_tools is None, "claude_agent_sdk not installed")
class BoardTools(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ws("customer", "add", "acme", "--name", "Acme")
        ws("project", "add", "acme", "shop", "--path", "shop")
        state = albert_tools.SessionState(chat_session_id="test")
        cls.tools = {t.name: t.handler for t in albert_tools.make_albert_tools(state)}

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(TMP, ignore_errors=True)

    def call(self, name, **args):
        return asyncio.run(self.tools[name](args))

    def text(self, res):
        return res["content"][0]["text"]

    def test_start_run_in_cards_mode_adds_ready_card(self):
        res = self.call("start_albert_run", project_path="acme/shop", goal="Add a health endpoint")
        self.assertNotIn("is_error", res, self.text(res))
        cards = ws("card", "list", "acme", "shop", "--column", "ready")
        self.assertTrue(any(c["goal"] == "Add a health endpoint" for c in cards))

    def test_start_run_resolves_project_by_folder(self):
        res = self.call("start_albert_run", project_path="/projects/shop", goal="Write tests")
        self.assertNotIn("is_error", res, self.text(res))

    def test_unknown_project_lists_known_ones(self):
        res = self.call("start_albert_run", project_path="nope", goal="x")
        self.assertTrue(res.get("is_error"))
        self.assertIn("acme/shop", self.text(res))

    def test_flag_shaped_title_is_kept_verbatim(self):
        res = self.call("add_card", customer="acme", project="shop", title="--goal x", goal="g", column="backlog")
        self.assertNotIn("is_error", res, self.text(res))
        cards = ws("card", "list", "acme", "shop", "--column", "backlog")
        self.assertTrue(any(c["title"] == "--goal x" for c in cards))

    def test_add_card_refuses_dispatcher_columns(self):
        res = self.call("add_card", customer="acme", project="shop", title="t", goal="g", column="in_progress")
        self.assertTrue(res.get("is_error"))

    def test_move_card_between_human_columns(self):
        card = ws("card", "add", "acme", "shop", "--title", "parked")
        res = self.call("move_card", customer="acme", project="shop", card_id=card["id"], to="blocked", note="-waiting on API keys")
        self.assertNotIn("is_error", res, self.text(res))
        moved = ws("card", "get", "acme", "shop", card["id"])
        self.assertEqual(moved["column"], "blocked")
        self.assertEqual(moved["history"][-1]["by"], "chat")

    def test_path_traversal_ids_rejected(self):
        res = self.call("add_card", customer="..", project="shop", title="t", goal="g", column="backlog")
        self.assertTrue(res.get("is_error"))
        res = self.call("move_card", customer="acme", project="shop", card_id="../x", to="ready", note="")
        self.assertTrue(res.get("is_error"))

    def test_schedule_add_pause_resume(self):
        res = self.call("add_schedule", customer="acme", project="shop", cron="30 7 * * 1-5", title="Morning triage", goal="Triage new issues")
        self.assertNotIn("is_error", res, self.text(res))
        sid = ws("schedule", "list", "acme", "shop")["schedules"][-1]["id"]
        res = self.call("pause_schedule", customer="acme", project="shop", schedule_id=sid, action="pause")
        self.assertNotIn("is_error", res, self.text(res))
        self.assertFalse(ws("schedule", "list", "acme", "shop")["schedules"][-1]["enabled"])
        self.call("pause_schedule", customer="acme", project="shop", schedule_id=sid, action="resume")
        self.assertTrue(ws("schedule", "list", "acme", "shop")["schedules"][-1]["enabled"])

    def test_too_frequent_schedule_is_refused(self):
        res = self.call("add_schedule", customer="acme", project="shop", cron="*/5 * * * *", title="spam", goal="g")
        self.assertTrue(res.get("is_error"))

    def test_resume_refuses_running_or_unknown_run(self):
        res = self.call("resume_run", run_id="no-such-run")
        self.assertTrue(res.get("is_error"))


if __name__ == "__main__":
    unittest.main()
