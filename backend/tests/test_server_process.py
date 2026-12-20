"""Starts the real server in its own process, the way start.ps1 does.

The environment has PYTHONIOENCODING and PYTHONUTF8 removed so Python falls
back to the Windows code page (cp1252) for its log output, as it does on a
default Windows console. A song name with characters outside that code page
must not cause logging errors.
"""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
import soundfile as sf

from tests.conftest import SR, make_song

BACKEND_DIR = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.slow


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_server_process_without_utf8_console_settings(tmp_path: Path) -> None:
    pytest.importorskip("demucs")
    port = _free_port()
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
    env["MU3D_CACHE_DIR"] = str(tmp_path / "cache")
    log_path = tmp_path / "server.log"
    with log_path.open("wb") as log:
        proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", str(port)],
            cwd=BACKEND_DIR,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            base = f"http://127.0.0.1:{port}"
            deadline = time.time() + 120
            while True:
                try:
                    if httpx.get(f"{base}/api/health", timeout=2).status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                assert proc.poll() is None, log_path.read_text(errors="replace")
                assert time.time() < deadline, "server did not start"
                time.sleep(0.5)

            song = tmp_path / "Café – Ünïcödé 日本.wav"
            sf.write(song, make_song(2.0).T, SR, subtype="PCM_16")
            with song.open("rb") as fh:
                r = httpx.post(
                    f"{base}/api/tracks",
                    files={"file": (song.name, fh, "audio/wav")},
                    data={"model": "htdemucs"},
                    timeout=60,
                )
            assert r.status_code == 200, r.text
            track_id = r.json()["id"]
            deadline = time.time() + 300
            while True:
                body = httpx.get(f"{base}/api/tracks/{track_id}", timeout=10).json()
                if body["status"] not in ("queued", "processing"):
                    break
                assert time.time() < deadline, "separation did not finish"
                time.sleep(0.5)
            assert body["status"] == "completed", body
            assert body["title"] == "Café – Ünïcödé 日本"
            stem = httpx.get(f"{base}{body['stems'][0]['url']}", timeout=30)
            assert stem.status_code == 200 and stem.content[:4] == b"fLaC"
        finally:
            proc.terminate()
            proc.wait(30)
    output = log_path.read_bytes().decode("cp1252", errors="replace")
    assert "Separated track" in output
    assert "Logging error" not in output
    assert "UnicodeEncodeError" not in output
    assert "Traceback" not in output
