"""Post-processing of separated stems.

Demucs' six-stem model always returns a guitar and a piano stem, even for a
song without either instrument. Those optional stems are kept only when they
carry a meaningful share of the song's energy; otherwise they are merged back
into "other" so the app never shows an instrument the model did not
reliably find. This check uses loudness only. It never guesses instrument
identities from frequency ranges.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

STEM_ORDER: tuple[str, ...] = ("vocals", "drums", "bass", "guitar", "piano", "strings", "other")
STEM_LABELS: dict[str, str] = {
    "vocals": "Vocals",
    "drums": "Drums",
    "bass": "Bass",
    "guitar": "Guitar",
    "piano": "Piano",
    "strings": "Strings",
    "other": "Other instruments",
}
#: Stems that are only kept when the model found enough of them.
OPTIONAL_STEMS: frozenset[str] = frozenset({"guitar", "piano", "strings"})
FOLD_TARGET = "other"

WINDOW_SECONDS = 0.5
SILENCE_DBFS = -50.0
#: A window counts as "this instrument is playing" when the stem is within this
#: many dB of the full mix in that window.
ACTIVE_RELATIVE_DB = -20.0
PEAK_CEILING = 0.999


@dataclass(frozen=True)
class StemStats:
    rms_db: float
    relative_db: float
    activity: float
    peak: float


@dataclass(frozen=True)
class FoldDecision:
    name: str
    into: str
    reason: str


def _db(value: float) -> float:
    return 20.0 * float(np.log10(max(value, 1e-12)))


def _rms(audio: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) if audio.size else 0.0


def _window_rms(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    mono = audio.mean(axis=0) if audio.ndim == 2 else audio
    size = max(1, int(WINDOW_SECONDS * sample_rate))
    count = mono.shape[0] // size
    if count == 0:
        return np.array([_rms(mono)])
    frames = mono[: count * size].reshape(count, size).astype(np.float64)
    return np.sqrt(np.mean(frames * frames, axis=1))


def stem_stats(stem: np.ndarray, mix: np.ndarray, sample_rate: int) -> StemStats:
    stem_rms = _rms(stem)
    mix_rms = _rms(mix)
    stem_windows = _window_rms(stem, sample_rate)
    mix_windows = _window_rms(mix, sample_rate)
    n = min(stem_windows.size, mix_windows.size)
    stem_windows, mix_windows = stem_windows[:n], mix_windows[:n]
    loud_enough = mix_windows > 10 ** (SILENCE_DBFS / 20)
    present = stem_windows >= mix_windows * 10 ** (ACTIVE_RELATIVE_DB / 20)
    considered = int(loud_enough.sum())
    activity = float((present & loud_enough).sum() / considered) if considered else 0.0
    return StemStats(
        rms_db=_db(stem_rms),
        relative_db=_db(stem_rms) - _db(mix_rms),
        activity=activity,
        peak=float(np.max(np.abs(stem))) if stem.size else 0.0,
    )


def _reason(name: str, stats: StemStats, min_db: float) -> str:
    label = STEM_LABELS.get(name, name.title())
    if stats.relative_db < min_db:
        detail = "too little"
    else:
        detail = f"only brief moments ({stats.activity:.0%} of the song) of"
    return (
        f"The AI model found {detail} {label.lower()} in this song to separate it reliably, "
        f"so it stays part of {STEM_LABELS[FOLD_TARGET]}."
    )


def fold_unreliable_stems(
    stems: dict[str, np.ndarray],
    mix: np.ndarray,
    sample_rate: int,
    min_relative_db: float,
    min_activity: float,
) -> tuple[dict[str, np.ndarray], list[FoldDecision], dict[str, StemStats]]:
    """Merges optional stems that are too faint or too rare into "other"."""
    result = {name: audio for name, audio in stems.items()}
    folded: list[FoldDecision] = []
    stats = {name: stem_stats(audio, mix, sample_rate) for name, audio in stems.items()}
    if FOLD_TARGET not in result:
        return result, folded, stats
    for name in sorted(n for n in stems if n in OPTIONAL_STEMS):
        s = stats[name]
        if s.relative_db < min_relative_db or s.activity < min_activity:
            result[FOLD_TARGET] = result[FOLD_TARGET] + result.pop(name)
            folded.append(FoldDecision(name=name, into=FOLD_TARGET, reason=_reason(name, s, min_relative_db)))
    if folded:
        stats[FOLD_TARGET] = stem_stats(result[FOLD_TARGET], mix, sample_rate)
    return result, folded, stats


def match_lengths(stems: dict[str, np.ndarray], length: int) -> dict[str, np.ndarray]:
    """Trims or zero-pads every stem to exactly `length` samples so they stay aligned."""
    out: dict[str, np.ndarray] = {}
    for name, audio in stems.items():
        if audio.shape[-1] > length:
            audio = audio[..., :length]
        elif audio.shape[-1] < length:
            audio = np.pad(audio, ((0, 0), (0, length - audio.shape[-1])))
        out[name] = np.ascontiguousarray(audio, dtype=np.float32)
    return out


def prevent_clipping(stems: dict[str, np.ndarray]) -> tuple[dict[str, np.ndarray], float]:
    """Scales all stems by one shared factor when any would clip, keeping their balance."""
    peak = max((float(np.max(np.abs(a))) for a in stems.values() if a.size), default=0.0)
    if peak <= PEAK_CEILING:
        return stems, 1.0
    gain = PEAK_CEILING / peak
    return {name: (audio * gain).astype(np.float32) for name, audio in stems.items()}, gain


def ordered(names: list[str] | tuple[str, ...]) -> list[str]:
    rank = {n: i for i, n in enumerate(STEM_ORDER)}
    return sorted(names, key=lambda n: (rank.get(n, len(STEM_ORDER)), n))
