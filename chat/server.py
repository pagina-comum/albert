"""Albert Chat entrypoint: Chainlit behind an Origin guard.

WHY THIS FILE EXISTS (do not "simplify" it back to `chainlit run app.py`):

Chainlit's `allow_origins` setting only reaches Starlette's HTTP CORS middleware.
The Socket.IO transport that carries the actual chat traffic validates nothing:
`chainlit/server.py` constructs the server with `cors_allowed_origins=[]`, and
`engineio/async_server.py` skips its Origin check entirely when that list is empty.
Browsers do not apply CORS to WebSocket, so with `chainlit run` ANY page you happen
to be browsing can open `ws://127.0.0.1:4401/ws/socket.io/`, drive a full concierge
session, and read the replies (cross-site WebSocket hijacking). Verified against
this install: a handshake carrying `Origin: https://evil.example` was answered with
a session id.

That matters more here than in a stock Chainlit app, because this concierge can
queue steering messages and launch `/albert` runs, so a drive-by page would reach
agentic code execution on the machine.

The guard below runs as pure ASGI in front of everything, so it sees `websocket`
scopes as well as `http` ones, and rejects any request whose Origin is not this
service's own. Requests with no Origin header (curl, the local browser's top-level
navigation) are allowed: browsers always send Origin on the cross-origin paths that
matter here (WebSocket handshakes and fetch/XHR).

Run with:  uvicorn server:app --host 127.0.0.1 --port 4401
"""

import os

from fastapi import FastAPI
from chainlit.utils import mount_chainlit

HOST = os.environ.get("ALBERT_CHAT_HOST", "127.0.0.1")
PORT = os.environ.get("ALBERT_CHAT_PORT", "4401")
# Inside Docker the service listens on 4401 but the browser sees whatever host port compose
# published; the Origin the browser sends carries that public port.
PUBLIC_PORT = os.environ.get("ALBERT_CHAT_PUBLIC_PORT", PORT)

# Only this service's own origins. The console embeds the chat in an iframe, and an
# iframe's requests carry the IFRAME's origin (this service), not the console's, so
# the console's port does not belong here.
# Other names the chat is opened under (a phone on your network, a tunnel): the same list
# the console takes in ALBERT_CONSOLE_ALLOWED_HOSTS, passed here as ALBERT_CHAT_ALLOWED_HOSTS.
# Both schemes are listed because a tunnel terminates TLS in front of this service.
EXTRA_HOSTS = [h.strip().lower() for h in os.environ.get("ALBERT_CHAT_ALLOWED_HOSTS", "").split(",") if h.strip()]
ALLOWED_ORIGINS = frozenset(
    {
        f"http://127.0.0.1:{PUBLIC_PORT}",
        f"http://localhost:{PUBLIC_PORT}",
        f"http://[::1]:{PUBLIC_PORT}",
        *(f"{scheme}://{h}:{PUBLIC_PORT}" for h in EXTRA_HOSTS for scheme in ("http", "https")),
    }
)


class OriginGuard:
    """Reject http/websocket scopes carrying a foreign Origin header."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            origin = None
            for name, value in scope.get("headers") or []:
                if name == b"origin":
                    origin = value.decode("latin-1")
                    break
            if origin is not None and origin not in ALLOWED_ORIGINS:
                if scope["type"] == "websocket":
                    # Refuse the handshake outright.
                    await send({"type": "websocket.close", "code": 1008})
                    return
                await send(
                    {
                        "type": "http.response.start",
                        "status": 403,
                        "headers": [(b"content-type", b"text/plain; charset=utf-8")],
                    }
                )
                await send({"type": "http.response.body", "body": b"forbidden origin\n"})
                return
        await self.app(scope, receive, send)


app = FastAPI()
mount_chainlit(app=app, target=os.path.join(os.path.dirname(__file__), "app.py"), path="")
app = OriginGuard(app)
