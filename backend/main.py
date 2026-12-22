"""Music Universe 3D separation service.

Run from the backend folder:
    .venv\\Scripts\\python -m uvicorn main:app --host 127.0.0.1 --port 8000
"""

from __future__ import annotations

import logging
import mimetypes
import threading
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from api.live_routes import router as live_router
from api.routes import router
from config import Settings, load_settings, log_text
from live.bridge import AudioBridge
from processing.jobs import JobManager
from separation.base import Separator

log = logging.getLogger("mu3d")

# Live input needs the microphone permission on this page only; camera, location
# and screen capture are never used, so they are switched off.
PERMISSIONS_POLICY = "microphone=(self), camera=(), geolocation=(), display-capture=()"


def _configure_logging() -> None:
    root = logging.getLogger()
    if not root.handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("mu3d").setLevel(logging.INFO)


def create_app(settings: Settings | None = None, separator: Separator | None = None) -> FastAPI:
    settings = settings or load_settings()
    _configure_logging()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        sep = separator
        if sep is None:
            from separation.demucs_separator import DemucsSeparator

            sep = DemucsSeparator(settings)
        # Importing PyTorch takes a few seconds; do it before accepting requests.
        available = sep.available()
        log.info(
            "Separation engine available=%s device=%s (%s)",
            available,
            sep.device(),
            log_text(sep.device_name()),
        )
        jobs = JobManager(settings, sep)
        jobs.start()
        app.state.separator = sep
        app.state.jobs = jobs
        try:
            yield
        finally:
            jobs.stop()

    app = FastAPI(title="Music Universe 3D separation service", version="1.0.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.bridge = AudioBridge(settings)
    # One Live AI session and one bridge stream at a time: both use the whole CPU or a device.
    app.state.live_ai_lock = threading.Lock()
    app.state.bridge_lock = threading.Lock()

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def reject_oversized_uploads(request: Request, call_next):  # type: ignore[no-untyped-def]
        # Refuse oversized uploads before the body is received.
        if request.method == "POST" and request.url.path == "/api/tracks":
            length = request.headers.get("content-length")
            if length and length.isdigit() and int(length) > settings.max_upload_bytes + 1024 * 1024:
                return JSONResponse(
                    {"detail": f"The file is larger than the {settings.max_upload_mb} MB upload limit."},
                    status_code=413,
                )
        return await call_next(request)

    @app.middleware("http")
    async def add_permissions_policy(request: Request, call_next):  # type: ignore[no-untyped-def]
        # Only this page may ask for an audio input (live input); other powerful features stay off.
        response = await call_next(request)
        response.headers.setdefault("Permissions-Policy", PERMISSIONS_POLICY)
        return response

    app.include_router(router)
    app.include_router(live_router)

    index = settings.frontend_dist / "index.html"
    if index.is_file():
        # Some Windows registries map .js to text/plain, which browsers refuse for module scripts.
        for ext, mime in ((".js", "text/javascript"), (".mjs", "text/javascript"), (".css", "text/css"), (".svg", "image/svg+xml")):
            mimetypes.add_type(mime, ext)
        app.mount("/", StaticFiles(directory=settings.frontend_dist, html=True), name="frontend")

    return app


app = create_app()
