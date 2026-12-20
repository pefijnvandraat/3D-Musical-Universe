"""Runs the real Demucs model. Marked slow; skipped when Demucs is not installed."""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest

from config import Settings
from separation.base import SeparationCancelled
from separation.demucs_separator import DemucsSeparator

SR = 44100
pytestmark = pytest.mark.slow


def _drums_then_bass(seconds_each: float = 5.0) -> np.ndarray:
    """First half: a kick/snare/hi-hat groove only. Second half: a bass line only."""
    n = int(seconds_each * SR)
    rng = np.random.default_rng(3)
    drums = np.zeros(n)
    beat = int(0.25 * SR)
    for k, i in enumerate(range(0, n, beat)):
        length = min(int(0.2 * SR), n - i)
        t = np.arange(length) / SR
        if k % 4 == 0:
            hit = np.sin(2 * np.pi * (50 + 120 * np.exp(-t * 40)) * t) * np.exp(-t * 18)
        elif k % 4 == 2:
            hit = rng.normal(0, 0.6, length) * np.exp(-t * 25) + 0.4 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 30)
        else:
            hit = rng.normal(0, 0.25, length) * np.exp(-t * 90)
        drums[i : i + length] += hit
    t = np.arange(n) / SR
    notes = [55.0, 55.0, 65.41, 73.42, 49.0, 49.0, 61.74, 55.0]
    freq = np.repeat(notes, int(np.ceil(n / len(notes))))[:n]
    phase = 2 * np.pi * np.cumsum(freq) / SR
    env = 0.6 + 0.4 * np.abs(np.sin(np.pi * t * 2))
    bass = (np.sin(phase) + 0.35 * np.sin(2 * phase) + 0.12 * np.sin(3 * phase)) * env
    mono = np.concatenate([0.5 * drums, 0.45 * bass])
    return np.stack([mono, mono]).astype(np.float32)


@pytest.fixture(scope="module")
def separator() -> DemucsSeparator:
    sep = DemucsSeparator(Settings())
    if not sep.available():
        pytest.skip("Demucs is not installed")
    return sep


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x))))


def test_demucs_separates_drums_and_bass(separator: DemucsSeparator) -> None:
    audio = _drums_then_bass()
    progress: list[float] = []
    stems = separator.separate(audio, SR, "htdemucs", progress.append, lambda: False)

    assert set(stems) == {"vocals", "drums", "bass", "other"}
    for name, stem in stems.items():
        assert stem.shape == audio.shape, name
        assert np.all(np.isfinite(stem)), name

    half = audio.shape[1] // 2
    drums_part = slice(0, half)
    bass_part = slice(half, None)
    # Each instrument lands in its own stem, in the part of the song where it plays.
    assert _rms(stems["drums"][:, drums_part]) > 4 * _rms(stems["bass"][:, drums_part])
    assert _rms(stems["bass"][:, bass_part]) > 4 * _rms(stems["drums"][:, bass_part])
    assert _rms(stems["drums"][:, drums_part]) > 4 * _rms(stems["drums"][:, bass_part])
    # Together the stems rebuild the song closely.
    residual = sum(stems.values()) - audio
    assert _rms(residual) < 0.1 * _rms(audio)

    assert progress == sorted(progress)
    assert progress[-1] == 1.0
    assert len(progress) >= 3


def test_demucs_six_stem_model_returns_guitar_and_piano(separator: DemucsSeparator) -> None:
    audio = _drums_then_bass(2.0)
    stems = separator.separate(audio, SR, "htdemucs_6s", lambda p: None, lambda: False)
    assert set(stems) == {"vocals", "drums", "bass", "guitar", "piano", "other"}


def test_demucs_stops_when_cancelled(separator: DemucsSeparator) -> None:
    audio = _drums_then_bass(10.0)
    calls = {"n": 0}

    def cancelled() -> bool:
        calls["n"] += 1
        return calls["n"] > 2

    with pytest.raises(SeparationCancelled):
        separator.separate(audio, SR, "htdemucs", lambda p: None, cancelled)


def test_unavailable_gpu_falls_back_to_cpu() -> None:
    sep = DemucsSeparator(replace(Settings(), device="cuda"))
    if not sep.available():
        pytest.skip("Demucs is not installed")
    import torch

    expected = "cuda" if torch.cuda.is_available() else "cpu"
    assert sep.device() == expected
