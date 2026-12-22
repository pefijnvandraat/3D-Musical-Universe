"""Source separation with Demucs (Hybrid Transformer Demucs, Meta AI).

Uses the in-process Python API so the backend can report real progress per
processed chunk and stop a running job when the user cancels.
"""

from __future__ import annotations

import logging
import math
import threading
from typing import Any

import numpy as np

from config import Settings, log_text

from .base import (
    CancelCheck,
    LiveWindow,
    ModelSpec,
    ProgressCallback,
    SeparationCancelled,
    SeparationUnavailable,
)

log = logging.getLogger("mu3d.demucs")

MODELS: tuple[ModelSpec, ...] = (
    ModelSpec(
        id="htdemucs_6s",
        label="Six instruments",
        stems=("vocals", "drums", "bass", "guitar", "piano", "other"),
        description=(
            "Separates vocals, drums, bass, guitar and piano. Guitar and piano are only shown "
            "when the model finds enough of them; otherwise they stay in Other instruments."
        ),
    ),
    ModelSpec(
        id="htdemucs",
        label="Four stems (faster)",
        stems=("vocals", "drums", "bass", "other"),
        description="The most dependable split: vocals, drums, bass and everything else.",
    ),
    ModelSpec(
        id="htdemucs_ft",
        label="Four stems, best quality (slow)",
        stems=("vocals", "drums", "bass", "other"),
        description=(
            "A fine-tuned version of the four-stem model. About four times slower and "
            "downloads roughly 320 MB the first time it is used."
        ),
    ),
)


class DemucsSeparator:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._models: dict[str, Any] = {}
        self._model_lock = threading.Lock()
        self._run_lock = threading.Lock()
        self._available: bool | None = None
        self._device: str | None = None

    # -- capabilities -----------------------------------------------------

    def available(self) -> bool:
        if self._available is None:
            try:
                import demucs.apply  # noqa: F401
                import demucs.pretrained  # noqa: F401
                import torch

                if self._settings.torch_threads > 0:
                    torch.set_num_threads(self._settings.torch_threads)
                self._available = True
            except Exception as exc:  # ImportError or a broken torch install
                log.warning("Demucs is not available: %s", log_text(exc))
                self._available = False
        return self._available

    def device(self) -> str:
        if self._device is None:
            if not self.available():
                self._device = "none"
                return self._device
            import torch

            wanted = self._settings.device
            cuda = torch.cuda.is_available()
            mps = bool(getattr(torch.backends, "mps", None) and torch.backends.mps.is_available())
            if wanted == "auto":
                self._device = "cuda" if cuda else "mps" if mps else "cpu"
            elif wanted == "cuda" and not cuda or wanted == "mps" and not mps:
                log.warning("Requested device %s is not available, using the CPU", wanted)
                self._device = "cpu"
            else:
                self._device = wanted
        return self._device

    def device_name(self) -> str:
        device = self.device()
        if device == "none":
            return "not available"
        import torch

        if device.startswith("cuda"):
            return f"GPU: {torch.cuda.get_device_name(0)}"
        if device == "mps":
            return "Apple GPU (Metal)"
        return f"CPU, {torch.get_num_threads()} threads"

    def models(self) -> list[ModelSpec]:
        return list(MODELS)

    # -- separation -------------------------------------------------------

    def _load(self, model_id: str) -> Any:
        if model_id not in {m.id for m in MODELS}:
            raise SeparationUnavailable(f'Unknown separation model "{model_id}".')
        with self._model_lock:
            model = self._models.get(model_id)
            if model is None:
                from demucs.pretrained import get_model

                log.info("Loading Demucs model %s", model_id)
                try:
                    model = get_model(model_id)
                except Exception as exc:
                    raise SeparationUnavailable(
                        f'The AI model "{model_id}" could not be loaded. If this is the first time it is '
                        "used, check the internet connection so it can be downloaded, then try again."
                    ) from exc
                model.eval()
                self._models[model_id] = model
            return model

    def preload(self, model_id: str) -> None:
        self._load(model_id)

    def separate(
        self,
        audio: np.ndarray,
        sample_rate: int,
        model_id: str,
        on_progress: ProgressCallback,
        is_cancelled: CancelCheck,
    ) -> dict[str, np.ndarray]:
        if not self.available():
            raise SeparationUnavailable("Demucs is not installed on the server.")
        import torch
        from demucs.apply import BagOfModels, apply_model

        model = self._load(model_id)
        if sample_rate != model.samplerate:
            raise ValueError(f"Expected {model.samplerate} Hz audio, got {sample_rate} Hz")

        wav = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32))
        reference = wav.mean(0)
        mean = reference.mean()
        std = reference.std()
        if not torch.isfinite(std) or float(std) < 1e-8:
            std = torch.tensor(1.0)
        wav = (wav - mean) / std

        sub_models = list(model.models) if isinstance(model, BagOfModels) else [model]
        shifts = max(0, int(self._settings.shifts))
        overlap = float(self._settings.overlap)
        segment_length = int(model.samplerate * float(sub_models[0].segment))
        stride = max(1, int((1 - overlap) * segment_length))
        max_shift = int(0.5 * model.samplerate) if shifts else 0
        chunks_per_pass = math.ceil((wav.shape[-1] + max_shift) / stride)
        total = max(1, len(sub_models) * max(1, shifts) * chunks_per_pass)
        done = 0

        def callback(info: dict[str, Any]) -> None:
            nonlocal done
            if is_cancelled():
                raise SeparationCancelled()
            if info.get("state") == "end":
                done += 1
                on_progress(min(0.99, done / total))

        def run(device: str) -> torch.Tensor:
            return apply_model(
                model,
                wav[None],
                device=device,
                shifts=shifts,
                split=True,
                overlap=overlap,
                progress=False,
                num_workers=0,
                callback=callback,
            )

        with self._run_lock:
            device = self.device()
            try:
                out = run(device)
            except SeparationCancelled:
                raise
            except RuntimeError as exc:
                if device == "cpu":
                    raise
                # GPU out of memory or an unsupported operation: finish on the CPU instead.
                log.warning("Separation on %s failed (%s); retrying on the CPU", device, log_text(exc)[:200])
                if device.startswith("cuda"):
                    torch.cuda.empty_cache()
                done = 0
                out = run("cpu")

        out = out[0] * std + mean
        on_progress(1.0)
        return {name: out[i].cpu().numpy().astype(np.float32) for i, name in enumerate(model.sources)}

    def live_window(self, model_id: str) -> LiveWindow:
        """Prepares one-window separation for Live AI (no splitting, no random shifts)."""
        if not self.available():
            raise SeparationUnavailable("Demucs is not installed on the server.")
        import torch
        from demucs.apply import BagOfModels, apply_model

        model = self._load(model_id)
        sub_models = list(model.models) if isinstance(model, BagOfModels) else [model]
        window_seconds = float(min(float(getattr(m, "segment", 7.8)) for m in sub_models))
        device = self.device()
        spec = next((m for m in MODELS if m.id == model_id), None)

        def separate(audio: np.ndarray) -> dict[str, np.ndarray]:
            nonlocal device
            wav = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32))
            reference = wav.mean(0)
            mean = reference.mean()
            std = reference.std()
            if not torch.isfinite(std) or float(std) < 1e-8:
                std = torch.tensor(1.0)
            wav = (wav - mean) / std
            with torch.inference_mode():
                try:
                    out = apply_model(model, wav[None], device=device, shifts=0, split=False, progress=False, num_workers=0)
                except RuntimeError as exc:
                    if device == "cpu":
                        raise
                    log.warning("Live separation on %s failed (%s); using the CPU", device, log_text(exc)[:200])
                    device = "cpu"
                    out = apply_model(model, wav[None], device=device, shifts=0, split=False, progress=False, num_workers=0)
            out = out[0] * std + mean
            return {name: out[i].cpu().numpy().astype(np.float32) for i, name in enumerate(model.sources)}

        return LiveWindow(
            separate=separate,
            sources=tuple(model.sources),
            sample_rate=int(model.samplerate),
            window_seconds=window_seconds,
            label=spec.label if spec else model_id,
        )
