"""Who may use the live sockets.

WebSockets are not covered by CORS, so any web page could try to open
ws://127.0.0.1:8000/... in the background. The live sockets therefore accept
only connections that come from this computer (loopback address) AND from a
page of this app: the service's own address or one of the configured
development origins. Browsers always send the page's Origin with a WebSocket
request and pages cannot change it.
"""

from __future__ import annotations

from starlette.websockets import WebSocket

from config import Settings

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "testclient"})


def websocket_problem(ws: WebSocket, settings: Settings) -> str | None:
    """A reason to refuse the connection, or None when it may proceed."""
    client = ws.client.host if ws.client else None
    if client not in LOOPBACK_HOSTS:
        return "Live audio is only available to a browser on the same computer."
    origin = ws.headers.get("origin")
    if origin is None:
        # Not a browser (for example a local test tool); it runs on this computer anyway.
        return None
    host = ws.headers.get("host", "")
    same_origin = {f"http://{host}", f"https://{host}"}
    if origin in same_origin or origin in settings.cors_origins:
        return None
    return "This page is not allowed to use live audio."
