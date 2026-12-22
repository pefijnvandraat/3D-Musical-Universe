"""Common interface for source-separation engines."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Protocol

import numpy as np

ProgressCallback = Callable[[float], None]
CancelCheck = Callable[[], bool]


class SeparationCancelled(Exception):
    """Raised when the user cancels a running separation."""


class SeparationUnavailable(Exception):
    """The engine (or its model) cannot run on this machine. The message is shown to the user."""


@dataclass(frozen=True)
class ModelSpec:
    id: str
    label: str
    stems: tuple[str, ...]
    description: str


@dataclass(frozen=True)
class LiveWindow:
    """A loaded model that separates one short stereo window at a time (Live AI)."""

    separate: Callable[[np.ndarray], dict[str, np.ndarray]]
    sources: tuple[str, ...]
    sample_rate: int
    #: Longest window the model handles in one pass, in seconds.
    window_seconds: float
    label: str


class Separator(Protocol):
    def available(self) -> bool:
        """True when the engine and its dependencies are installed."""
        ...

    def device(self) -> str:
        """Short device id such as "cpu", "cuda" or "mps"."""
        ...

    def device_name(self) -> str:
        """Human readable device description."""
        ...

    def models(self) -> list[ModelSpec]:
        ...

    def separate(
        self,
        audio: np.ndarray,
        sample_rate: int,
        model_id: str,
        on_progress: ProgressCallback,
        is_cancelled: CancelCheck,
    ) -> dict[str, np.ndarray]:
        """Splits (channels, samples) audio into named stems of the same shape."""
        ...

    def live_window(self, model_id: str) -> LiveWindow:
        """Loads `model_id` for Live AI. Raises SeparationUnavailable when it cannot run."""
        ...
