"""Audio decoding, probing and writing.

FFmpeg is used when available because it reads almost every format
(MP3, AAC/M4A, OPUS, WMA, ...). Without FFmpeg the backend falls back to
libsndfile (WAV, FLAC, OGG, MP3, AIFF) and resamples in Python.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf

TARGET_SAMPLE_RATE = 44100
TARGET_CHANNELS = 2


class AudioDecodeError(Exception):
    """The file could not be read as audio. The message is shown to the user."""


@dataclass(frozen=True)
class AudioProbe:
    duration: float
    sample_rate: int
    channels: int
    codec: str


def _tool(name: str) -> str | None:
    override = os.environ.get(f"MU3D_{name.upper()}")
    if override:
        return override if Path(override).exists() else None
    return shutil.which(name)


def ffmpeg_path() -> str | None:
    return _tool("ffmpeg")


def ffprobe_path() -> str | None:
    return _tool("ffprobe")


def ffmpeg_available() -> bool:
    return ffmpeg_path() is not None and ffprobe_path() is not None


def _run(args: list[str], timeout: float) -> subprocess.CompletedProcess[bytes]:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
        creationflags=creationflags,
    )


def _unreadable(name: str) -> AudioDecodeError:
    return AudioDecodeError(
        f'"{name}" could not be read as audio. The file may be damaged or use an unusual format. '
        "Try converting it to MP3 or WAV."
    )


def probe(path: Path, display_name: str | None = None) -> AudioProbe:
    """Returns basic stream information, or raises AudioDecodeError."""
    name = display_name or path.name
    ffprobe = ffprobe_path()
    if ffprobe:
        result = _run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name,sample_rate,channels:format=duration",
                "-of",
                "json",
                str(path),
            ],
            timeout=60,
        )
        if result.returncode != 0:
            raise _unreadable(name)
        try:
            info = json.loads(result.stdout.decode("utf-8", errors="replace"))
        except json.JSONDecodeError as exc:
            raise _unreadable(name) from exc
        streams = info.get("streams") or []
        if not streams:
            raise AudioDecodeError(f'"{name}" does not contain an audio track.')
        stream = streams[0]
        duration_raw = (info.get("format") or {}).get("duration")
        try:
            duration = float(duration_raw) if duration_raw not in (None, "N/A") else 0.0
        except ValueError:
            duration = 0.0
        return AudioProbe(
            duration=duration,
            sample_rate=int(stream.get("sample_rate") or 0),
            channels=int(stream.get("channels") or 0),
            codec=str(stream.get("codec_name") or "unknown"),
        )
    try:
        info = sf.info(str(path))
    except Exception as exc:  # libsndfile raises a generic RuntimeError subclass
        raise _unreadable(name) from exc
    return AudioProbe(
        duration=float(info.duration),
        sample_rate=int(info.samplerate),
        channels=int(info.channels),
        codec=str(info.format).lower(),
    )


def decode(path: Path, display_name: str | None = None) -> np.ndarray:
    """Decodes to float32 stereo at 44.1 kHz with shape (2, samples)."""
    name = display_name or path.name
    ffmpeg = ffmpeg_path()
    if ffmpeg:
        result = _run(
            [
                ffmpeg,
                "-nostdin",
                "-v",
                "error",
                "-i",
                str(path),
                "-map",
                "0:a:0",
                "-vn",
                "-f",
                "f32le",
                "-acodec",
                "pcm_f32le",
                "-ac",
                str(TARGET_CHANNELS),
                "-ar",
                str(TARGET_SAMPLE_RATE),
                "-",
            ],
            timeout=600,
        )
        if result.returncode != 0 or not result.stdout:
            raise _unreadable(name)
        samples = np.frombuffer(result.stdout, dtype="<f4")
        usable = samples.size - samples.size % TARGET_CHANNELS
        audio = samples[:usable].reshape(-1, TARGET_CHANNELS).T.copy()
    else:
        try:
            data, sr = sf.read(str(path), dtype="float32", always_2d=True)
        except Exception as exc:
            raise _unreadable(name) from exc
        audio = data.T
        if audio.shape[0] == 1:
            audio = np.repeat(audio, 2, axis=0)
        elif audio.shape[0] > 2:
            audio = audio[:2]
        if sr != TARGET_SAMPLE_RATE:
            audio = _resample(audio, sr, TARGET_SAMPLE_RATE)
    if audio.shape[1] == 0:
        raise AudioDecodeError(f'"{name}" does not contain any audio samples.')
    if not np.all(np.isfinite(audio)):
        audio = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    return np.ascontiguousarray(audio, dtype=np.float32)


def _resample(audio: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    import julius  # installed with demucs
    import torch

    tensor = torch.from_numpy(np.ascontiguousarray(audio))
    return julius.resample_frac(tensor, source_rate, target_rate).numpy()


def write_flac(path: Path, audio: np.ndarray, sample_rate: int = TARGET_SAMPLE_RATE) -> None:
    """Writes (channels, samples) float audio as 16-bit FLAC, which every modern browser can decode."""
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(audio, -1.0, 1.0).T
    sf.write(str(path), clipped, sample_rate, format="FLAC", subtype="PCM_16")


def read_audio(path: Path) -> tuple[np.ndarray, int]:
    data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return data.T, int(sr)
