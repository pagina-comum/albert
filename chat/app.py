"""Albert Chat: Chainlit front end for the Albert harness.

Three voices, each its own headless Claude Code session (Agent SDK) per chat session:

- the concierge answers run questions and relays messages to A.L.B.E.R.T.;
- the Product Owner turns what you want into BACKLOG cards;
- the Project Manager assigns cards to agent roles, orders them, starts the work, and sets
  up customers and projects.

The chat profile picks who answers by default. "Product team" sends a message to the
Product Owner first and then to the Project Manager, with the PO's reply attached, so one
message becomes a planned and assigned backlog. A leading "@po", "@pm", "@team" or "@albert"
addresses one voice in any profile.

When the concierge queues a message for a run, a per-run watcher tails that run's
events.jsonl and posts A.L.B.E.R.T.'s chat.reply events into the conversation as they land.
"""

import asyncio
import re

import chainlit as cl
from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock

from albert_tools import SessionState
from concierge import PERSONAS, make_client
from config import STORE_ROOT
from reply_watcher import watch_replies

PROFILES = {
    "Concierge": "concierge",
    "Product team": "team",
    "Product owner": "product-owner",
    "Project manager": "project-manager",
}

MENTIONS = {
    "po": "product-owner",
    "product-owner": "product-owner",
    "pm": "project-manager",
    "project-manager": "project-manager",
    "team": "team",
    "albert": "concierge",
    "concierge": "concierge",
}
MENTION_RE = re.compile(r"^\s*@(" + "|".join(sorted(MENTIONS, key=len, reverse=True)) + r")\b[:,]?\s*", re.I)


def route(text: str, default: str) -> tuple[str, str]:
    """Who a message is for, and the message without its leading @mention."""
    m = MENTION_RE.match(text)
    if not m:
        return default, text
    return MENTIONS[m.group(1).lower()], text[m.end():].strip() or text


def handoff_to_pm(user_text: str, po_reply: str) -> str:
    """What the Project Manager sees in the Product team profile."""
    return (
        "The person wrote to the product team:\n\n"
        f"{user_text}\n\n"
        "The Product Owner replied (its card ids are on the board now):\n\n"
        f"{po_reply or '(no reply)'}\n\n"
        "Read the board, then assign, order and, only if the person asked to start, release "
        "those cards. If the Product Owner asked the person a question and added no cards, "
        "say in one line that you will plan once the backlog exists."
    )


@cl.set_chat_profiles
async def chat_profiles():
    return [
        cl.ChatProfile(
            name="Concierge",
            markdown_description="Ask about runs and boards, steer the running orchestrator, start work.",
            default=True,
        ),
        cl.ChatProfile(
            name="Product team",
            markdown_description="Say what you want built. The **Product Owner** writes the backlog, then the **Project Manager** assigns it to agents and starts it when you say go.",
        ),
        cl.ChatProfile(
            name="Product owner",
            markdown_description="Turn ideas into prioritized backlog cards with acceptance criteria.",
        ),
        cl.ChatProfile(
            name="Project manager",
            markdown_description="Assign cards to roles and models, order them, start work, set up customers and projects.",
        ),
    ]


@cl.on_chat_start
async def on_chat_start():
    state = SessionState(chat_session_id=cl.user_session.get("id") or "chat")
    default = PROFILES.get(cl.user_session.get("chat_profile") or "Concierge", "concierge")
    cl.user_session.set("state", state)
    cl.user_session.set("default", default)
    cl.user_session.set("clients", {})
    cl.user_session.set("watchers", {})
    # Connect the default voices up front so the first answer is not slowed by a cold start.
    for persona in (["product-owner", "project-manager"] if default == "team" else [default]):
        await client_for(persona)


async def client_for(persona: str):
    clients = cl.user_session.get("clients")
    if persona not in clients:
        client = make_client(cl.user_session.get("state"), persona)
        await client.connect()
        clients[persona] = client
    return clients[persona]


async def ask(persona: str, text: str) -> str | None:
    """Send text to one voice, stream its answer under its name, return the full answer."""
    author = PERSONAS[persona][0]
    try:
        client = await client_for(persona)
        reply = cl.Message(content="", author=author)
        parts: list[str] = []
        final = None
        await client.query(text)
        async for msg in client.receive_response():
            if isinstance(msg, AssistantMessage):
                for block in msg.content:
                    if isinstance(block, TextBlock) and block.text:
                        if parts:
                            await reply.stream_token("\n\n")
                        await reply.stream_token(block.text)
                        parts.append(block.text)
            elif isinstance(msg, ResultMessage):
                final = getattr(msg, "result", None)
    except Exception as e:  # surface, never crash the session
        await cl.Message(content=f"{author} error: {e}", author=author).send()
        return None
    if parts:
        await reply.send()
        return "\n\n".join(parts)
    if final:
        await cl.Message(content=str(final), author=author).send()
        return str(final)
    return ""


@cl.on_message
async def on_message(message: cl.Message):
    state = cl.user_session.get("state")
    watchers = cl.user_session.get("watchers")
    if state is None:
        await cl.Message(content="Session not initialized; reload the page.").send()
        return

    target, text = route(message.content, cl.user_session.get("default") or "concierge")
    if target == "team":
        po_reply = await ask("product-owner", text)
        if po_reply is not None:
            await ask("project-manager", handoff_to_pm(text, po_reply))
    else:
        await ask(target, text)

    # Start a reply watcher for any run this session messaged for the first time. Created
    # here, inside the session handler, so Chainlit's session context is inherited.
    for run_id in sorted(state.sent_runs):
        if run_id in watchers:
            continue
        events_path = STORE_ROOT / run_id / "events.jsonl"

        async def deliver(text: str):
            await cl.Message(content=text, author="A.L.B.E.R.T.").send()

        watchers[run_id] = asyncio.create_task(
            watch_replies(events_path, state.chat_session_id, deliver)
        )


@cl.on_stop
async def on_stop():
    for client in (cl.user_session.get("clients") or {}).values():
        try:
            await client.interrupt()
        except Exception:
            pass


@cl.on_chat_end
async def on_chat_end():
    for task in (cl.user_session.get("watchers") or {}).values():
        task.cancel()
    for client in (cl.user_session.get("clients") or {}).values():
        try:
            await client.disconnect()
        except Exception:
            pass
