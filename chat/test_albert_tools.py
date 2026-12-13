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


@unittest.skipIf(albert_tools is None, "claude_agent_sdk not installed")
class ProductTeam(unittest.TestCase):
    """The product owner writes backlog, the project manager assigns, orders and releases."""

    @classmethod
    def setUpClass(cls):
        (TMP / "projects" / "app").mkdir(parents=True, exist_ok=True)
        state = albert_tools.SessionState(chat_session_id="team")
        cls.po = {t.name: t.handler for t in albert_tools.make_albert_tools(state, "product-owner")}
        cls.pm = {t.name: t.handler for t in albert_tools.make_albert_tools(state, "project-manager")}

    def call(self, who, tool_name, **args):
        return asyncio.run(who[tool_name](args))

    def text(self, res):
        return res["content"][0]["text"]

    def test_1_pm_sets_up_customer_and_project(self):
        res = self.call(self.pm, "create_customer", id="globex", name="Globex", timezone="Europe/Lisbon", allowed_hours="08:00-20:00", days="1-5", week_tokens=5000000)
        self.assertNotIn("is_error", res, self.text(res))
        res = self.call(self.pm, "create_project", customer="globex", id="app", path="app", name="Globex app", allowed_roles=["worker", "designer"], model_cap="sonnet")
        self.assertNotIn("is_error", res, self.text(res))
        self.assertEqual(ws("roles", "get", "globex", "app")["allowed_roles"], ["worker", "designer"])
        brief = json.loads(self.text(self.call(self.pm, "get_board", customer="globex", project="app")))
        self.assertEqual(brief["roles"]["model_cap"], "sonnet")
        self.assertEqual(brief["customer"]["timezone"], "Europe/Lisbon")

    def test_2_project_folder_must_stay_under_projects_root(self):
        for bad in ("../..", "/etc", "//host/share", "missing-folder"):
            res = self.call(self.pm, "create_project", customer="globex", id="evil", path=bad)
            self.assertTrue(res.get("is_error"), bad)
        res = self.call(self.pm, "create_customer", id="Bad Id", name="x")
        self.assertTrue(res.get("is_error"))

    def test_3_po_adds_backlog_without_assignments(self):
        res = self.call(self.po, "add_backlog", customer="globex", project="app", cards=[
            {"title": "Orders API", "goal": "Expose orders", "success_criteria": "- GET /orders returns 200", "priority": 1, "labels": ["api"], "role": "devops", "column": "ready"},
            {"title": "Orders page", "goal": "List orders", "priority": 2, "labels": ["ui"]},
            {"title": "Export CSV", "goal": "Download orders as CSV", "priority": 3},
        ])
        self.assertNotIn("is_error", res, self.text(res))
        cards = ws("card", "list", "globex", "app")
        self.assertEqual([c["column"] for c in cards], ["backlog"] * 3)
        # the PO cannot assign or release, whatever the model puts in a card object
        self.assertTrue(all(c["role"] is None for c in cards))
        self.assertTrue(all(c["history"][0]["by"] == "product-owner" for c in cards))

    def test_4_pm_assigns_orders_and_releases(self):
        res = self.call(self.pm, "update_card", customer="globex", project="app", card_id="C-1", role="worker", model="sonnet")
        self.assertNotIn("is_error", res, self.text(res))
        res = self.call(self.pm, "update_card", customer="globex", project="app", card_id="C-2", role="designer", depends_on=["C-1"], note="needs the API")
        self.assertNotIn("is_error", res, self.text(res))
        card = ws("card", "get", "globex", "app", "C-2")
        self.assertEqual((card["role"], card["depends_on"]), ("designer", ["C-1"]))
        self.assertEqual(card["history"][-1]["by"], "project-manager")
        self.assertIn("assigned to designer", card["history"][-1]["note"])
        # a role the project does not allow, a model above the cap's vocabulary, a loop
        self.assertTrue(self.call(self.pm, "update_card", customer="globex", project="app", card_id="C-3", role="devops").get("is_error"))
        self.assertTrue(self.call(self.pm, "update_card", customer="globex", project="app", card_id="C-3", model="gpt").get("is_error"))
        self.assertTrue(self.call(self.pm, "update_card", customer="globex", project="app", card_id="C-1", depends_on=["C-2"]).get("is_error"))
        res = self.call(self.pm, "move_card", customer="globex", project="app", card_id="C-2", to="ready", note="")
        self.assertNotIn("is_error", res, self.text(res))
        brief = json.loads(self.text(self.call(self.pm, "get_board", customer="globex", project="app")))
        c2 = next(c for c in brief["cards"] if c["id"] == "C-2")
        self.assertEqual((c2["column"], c2["waiting_on"]), ("ready", ["C-1"]))
        self.assertEqual(ws("card", "get", "globex", "app", "C-2")["history"][-1]["by"], "project-manager")

    def test_6_po_asks_the_person_and_records_answers(self):
        res = self.call(self.po, "ask_you", customer="globex", project="app", title="Questions about exports",
                        orientation="I would ship CSV first, then PDF.", request="Exports please",
                        questions=[{"q": "Which formats?", "why": "PDF needs a renderer", "options": ["CSV", "CSV and PDF"], "suggested": "CSV"},
                                   {"q": "Who can export?", "suggested": "admins"}])
        self.assertNotIn("is_error", res, self.text(res))
        todo = [c for c in ws("card", "list", "globex", "app") if c.get("kind") == "questions"][-1]
        self.assertEqual((todo["column"], todo["role"], len(todo["questions"])), ("needs_you", None, 2))
        self.assertEqual(todo["history"][0]["by"], "product-owner")
        res = self.call(self.po, "record_answers", customer="globex", project="app", card_id=todo["id"], answers={"Q1": "CSV and PDF"})
        self.assertIn("still open", self.text(res))
        res = self.call(self.po, "record_answers", customer="globex", project="app", card_id=todo["id"], answers={}, finish=True)
        self.assertIn("answered and closed", self.text(res))
        card = ws("card", "get", "globex", "app", todo["id"])
        self.assertEqual(card["column"], "done")
        self.assertEqual([q["answer"] for q in card["questions"]], ["CSV and PDF", "admins"])
        # nobody can start a todo
        self.assertTrue(self.call(self.pm, "move_card", customer="globex", project="app", card_id=todo["id"], to="ready", note="").get("is_error"))

    def test_7_pm_lists_and_runs_a_playbook(self):
        subprocess.run(["node", str(RUNTIME / "_playbooks.mjs"), "starter", "globex", "app", "flaky-tests"], capture_output=True, text=True, check=True)
        listed = self.text(self.call(self.po, "list_playbooks", customer="globex", project="app"))
        self.assertIn("PB-1 'Hunt flaky tests': active", listed)
        self.assertIn("runs*=10", listed)
        res = self.call(self.pm, "run_playbook", customer="globex", project="app", playbook_id="pb-1", values={"runs": "25"})
        self.assertNotIn("is_error", res, self.text(res))
        card = [c for c in ws("card", "list", "globex", "app") if c.get("playbook") == "PB-1"][-1]
        self.assertEqual((card["column"], card["role"], card["title"]), ("backlog", "worker", "Hunt flaky tests (25 runs)"))
        self.assertEqual(card["history"][0]["by"], "project-manager")
        # bad value names, a required value emptied, unknown ids and columns are refused
        self.assertTrue(self.call(self.pm, "run_playbook", customer="globex", project="app", playbook_id="PB-1", values={"--column": "ready"}).get("is_error"))
        self.assertTrue(self.call(self.pm, "run_playbook", customer="globex", project="app", playbook_id="PB-1", values={"runs": " "}).get("is_error"))
        self.assertTrue(self.call(self.pm, "run_playbook", customer="globex", project="app", playbook_id="PB-9").get("is_error"))
        self.assertTrue(self.call(self.pm, "run_playbook", customer="globex", project="app", playbook_id="PB-1", column="done").get("is_error"))

    def test_5_toolsets_keep_voices_apart(self):
        self.assertEqual(set(albert_tools.TOOLSETS["product-owner"]), {"get_board", "add_backlog", "sync_tracker", "ask_you", "record_answers", "list_playbooks"})
        self.assertNotIn("run_playbook", albert_tools.TOOLSETS["product-owner"])
        self.assertNotIn("move_card", albert_tools.TOOLSETS["product-owner"])
        self.assertNotIn("add_backlog", albert_tools.TOOLSETS["project-manager"])
        self.assertNotIn("create_project", albert_tools.TOOLSETS["concierge"])


if __name__ == "__main__":
    unittest.main()
