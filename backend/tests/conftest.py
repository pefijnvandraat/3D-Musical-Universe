from __future__ import annotations

import shutil
import subprocess
import threading
import time
from dataclasses import replace
from pathlib import Path
from typing import Iterator

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from config import Settings
from main import create_app
from separation.base import LiveWindow, ModelSpec, SeparationCancelled

SR = 44100


class FakeSeparator:
    """Deterministic stand-in for Demucs so API tests run in seconds.

    Each stem is a fixed share of the mix, so the stems add up to the input
    exactly. The guitar share is tiny, which must make the backend fold it
    into "other". The app uses Demucs for files and Open-Unmix HQ for live input.
    """

    SHARES = {"vocals": 0.4, "drums": 0.25, "bass": 0.2, "guitar": 0.001, "piano": 0.1, "other": 0.049}

    def __init__(self, steps: int = 4, step_seconds: float = 0.0) -> None:
        self.steps = steps
        self.step_seconds = step_seconds
        self.calls = 0
        self.started = threading.Event()
        self.live_calls = 0
        self.live_seconds = 0.0

    def available(self) -> bool:
        return True

    def device(self) -> str:
        return "cpu"

    def device_name(self) -> str:
        return "Test CPU"

    def models(self) -> list[ModelSpec]:
        return [
            ModelSpec("htdemucs_6s", "Six instruments", tuple(self.SHARES), "test"),
            ModelSpec("htdemucs", "Four stems", ("vocals", "drums", "bass", "other"), "test"),
        ]

    def separate(self, audio, sample_rate, model_id, on_progress, is_cancelled):  # type: ignore[no-untyped-def]
        self.calls += 1
        self.started.set()
        for i in range(self.steps):
            if is_cancelled():
                raise SeparationCancelled()
            time.sleep(self.step_seconds)
            on_progress((i + 1) / self.steps)
        names = list(self.SHARES) if model_id == "htdemucs_6s" else ["vocals", "drums", "bass", "other"]
        shares = {n: self.SHARES[n] for n in names}
        if model_id != "htdemucs_6s":
            shares["other"] = 1 - sum(v for k, v in shares.items() if k != "other")
        return {n: (audio * s).astype(np.float32) for n, s in shares.items()}

    #: Live AI test window: short, so streaming tests run quickly.
    LIVE_WINDOW_SECONDS = 2.0
    LIVE_SHARES = {"drums": 0.25, "bass": 0.2, "other": 0.15, "vocals": 0.4}

    def live_window(self, model_id: str) -> LiveWindow:
        def separate(audio: np.ndarray) -> dict[str, np.ndarray]:
            self.live_calls += 1
            time.sleep(self.live_seconds)
            return {n: (audio * s).astype(np.float32) for n, s in self.LIVE_SHARES.items()}

        return LiveWindow(separate, tuple(self.LIVE_SHARES), SR, self.LIVE_WINDOW_SECONDS, "Four stems (test)")


def make_song(seconds: float = 3.0, sample_rate: int = SR) -> np.ndarray:
    """Stereo test signal: a chord plus short percussive bursts."""
    t = np.arange(int(seconds * sample_rate)) / sample_rate
    tone = 0.2 * np.sin(2 * np.pi * 220 * t) + 0.15 * np.sin(2 * np.pi * 330 * t) + 0.2 * np.sin(2 * np.pi * 55 * t)
    rng = np.random.default_rng(7)
    bursts = np.zeros_like(t)
    for start in np.arange(0, seconds, 0.5):
        i = int(start * sample_rate)
        n = int(0.08 * sample_rate)
        bursts[i : i + n] += rng.normal(0, 0.3, size=min(n, len(t) - i)) * np.exp(-np.arange(min(n, len(t) - i)) / 600)
    left = tone + bursts
    right = 0.9 * tone + bursts
    return np.stack([left, right]).astype(np.float32)


@pytest.fixture
def song_wav(tmp_path: Path) -> Path:
    path = tmp_path / "Test_Song.wav"
    sf.write(path, make_song().T, SR, subtype="PCM_16")
    return path


@pytest.fixture
def song_mp3(song_wav: Path, tmp_path: Path) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        pytest.skip("ffmpeg is not installed")
    path = tmp_path / "test song.mp3"
    subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(song_wav), "-b:a", "192k", str(path)], check=True)
    return path


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return replace(Settings(), cache_dir=tmp_path / "cache", frontend_dist=tmp_path / "no-dist")


@pytest.fixture
def fake() -> FakeSeparator:
    return FakeSeparator()


@pytest.fixture
def client(settings: Settings, fake: FakeSeparator) -> Iterator[TestClient]:
    app = create_app(settings, separator=fake)
    with TestClient(app) as c:
        yield c


def upload(client: TestClient, path: Path, model: str | None = None, content_type: str = "application/octet-stream"):
    data = {"model": model} if model else {}
    with path.open("rb") as fh:
        return client.post("/api/tracks", files={"file": (path.name, fh, content_type)}, data=data)


def wait_for(client: TestClient, track_id: str, timeout: float = 30.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/api/tracks/{track_id}").json()
        if body["status"] not in ("queued", "processing"):
            return body
        time.sleep(0.05)
    raise AssertionError(f"track {track_id} did not finish in {timeout} s")
