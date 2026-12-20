from __future__ import annotations

import numpy as np

from processing.stem_postprocess import (
    fold_unreliable_stems,
    match_lengths,
    ordered,
    prevent_clipping,
    stem_stats,
)

SR = 44100


def _noise(seconds: float, level: float, seed: int = 0) -> np.ndarray:
    return (np.random.default_rng(seed).normal(0, level, (2, int(seconds * SR)))).astype(np.float32)


def test_strong_optional_stem_is_kept() -> None:
    mix = _noise(4, 0.2)
    stems = {"guitar": mix * 0.5, "other": mix * 0.5}
    result, folded, _ = fold_unreliable_stems(stems, mix, SR, -24.0, 0.08)
    assert set(result) == {"guitar", "other"}
    assert folded == []


def test_faint_optional_stem_is_merged_into_other_without_losing_audio() -> None:
    mix = _noise(4, 0.2)
    stems = {"piano": mix * 0.01, "other": mix * 0.99}
    result, folded, stats = fold_unreliable_stems(stems, mix, SR, -24.0, 0.08)
    assert set(result) == {"other"}
    assert [f.name for f in folded] == ["piano"]
    assert "too little piano" in folded[0].reason
    np.testing.assert_allclose(result["other"], mix, atol=1e-6)
    assert stats["piano"].relative_db < -24


def test_brief_optional_stem_is_merged() -> None:
    mix = _noise(10, 0.2)
    guitar = np.zeros_like(mix)
    guitar[:, : int(0.4 * SR)] = mix[:, : int(0.4 * SR)] * 3  # loud but only 0.4 s of a 10 s song
    stems = {"guitar": guitar, "other": mix - guitar}
    s = stem_stats(guitar, mix, SR)
    assert s.relative_db > -24 and s.activity < 0.08
    _, folded, _ = fold_unreliable_stems(stems, mix, SR, -24.0, 0.08)
    assert [f.name for f in folded] == ["guitar"]
    assert "only brief moments" in folded[0].reason


def test_core_stems_are_never_folded() -> None:
    mix = _noise(4, 0.2)
    stems = {"vocals": mix * 0.001, "drums": mix * 0.001, "bass": mix * 0.001, "other": mix * 0.997}
    result, folded, _ = fold_unreliable_stems(stems, mix, SR, -24.0, 0.08)
    assert set(result) == set(stems)
    assert folded == []


def test_lengths_are_matched_exactly() -> None:
    stems = {"a": np.ones((2, 90), np.float32), "b": np.ones((2, 110), np.float32)}
    out = match_lengths(stems, 100)
    assert {k: v.shape for k, v in out.items()} == {"a": (2, 100), "b": (2, 100)}
    assert out["a"][:, 90:].sum() == 0


def test_clipping_prevention_keeps_the_balance_between_stems() -> None:
    stems = {"a": np.full((2, 10), 1.6, np.float32), "b": np.full((2, 10), 0.4, np.float32)}
    out, gain = prevent_clipping(stems)
    assert gain < 1
    assert np.max(np.abs(out["a"])) <= 0.999 + 1e-6
    assert np.isclose(out["a"][0, 0] / out["b"][0, 0], 4.0)
    same, unity = prevent_clipping({"a": np.full((2, 4), 0.5, np.float32)})
    assert unity == 1.0 and same["a"][0, 0] == 0.5


def test_stems_are_listed_in_a_stable_order() -> None:
    assert ordered(["other", "piano", "bass", "vocals", "drums", "guitar"]) == [
        "vocals",
        "drums",
        "bass",
        "guitar",
        "piano",
        "other",
    ]
