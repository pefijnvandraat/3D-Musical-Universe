"""Live inference for the four Open-Unmix HQ checkpoints (Zenodo 3370489).

The pretrained networks accept a stereo spectrogram. Compute it once per
window, then normalise the four predicted masks to reconstruct the mixture.
No torchaudio, audio files or model-specific streaming server are needed.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np

from separation.base import LiveWindow, SeparationUnavailable

MODEL_ID = "umxhq"
LABEL = "Open-Unmix HQ"
CHECKPOINTS = {
    "drums": "drums-9619578f.pth",
    "bass": "bass-8d85a5bd.pth",
    "other": "other-b52fbbf7.pth",
    "vocals": "vocals-b62c91ce.pth",
}
SAMPLE_RATE = 44100
WINDOW_SECONDS = 4.0


@lru_cache(maxsize=1)
def load_window(device: str) -> LiveWindow:
    import torch
    from torch import Tensor, nn
    from torch.nn import functional as F

    class MaskNetwork(nn.Module):
        """One target, with the layer shapes and parameter names in the HQ release."""

        def __init__(self, weights: dict[str, Tensor]) -> None:
            super().__init__()
            self.bins = weights["input_mean"].numel()
            for name in ("input_mean", "input_scale", "output_mean", "output_scale"):
                self.register_buffer(name, torch.empty_like(weights[name]))
            self.lstm = nn.LSTM(512, 256, num_layers=3, bidirectional=True)
            for i, (inputs, outputs) in enumerate(((2 * self.bins, 512), (1024, 512), (512, 4098)), 1):
                self.add_module(f"fc{i}", nn.Linear(inputs, outputs, bias=False))
                self.add_module(f"bn{i}", nn.BatchNorm1d(outputs))
            # The release also stores its sample rate and two copies of the Hann window.
            self.load_state_dict({name: weights[name] for name in self.state_dict()})

        def forward(self, magnitude: Tensor) -> Tensor:
            # One sequence per call: frames x stereo channels x frequency bins.
            features = (magnitude[..., : self.bins] + self.input_mean) * self.input_scale
            encoded = self.bn1(self.fc1(features.flatten(1))).tanh()
            context, _ = self.lstm(encoded)
            hidden = F.relu(self.bn2(self.fc2(torch.cat((encoded, context), dim=1))))
            prediction = self.bn3(self.fc3(hidden)).reshape_as(magnitude)
            return F.relu(prediction * self.output_scale + self.output_mean)

    models = []
    for filename in CHECKPOINTS.values():
        try:
            weights = torch.hub.load_state_dict_from_url(
                f"https://zenodo.org/records/3370489/files/{filename}",
                map_location="cpu", weights_only=True, check_hash=True, progress=False,
            )
            models.append(MaskNetwork(weights).eval().to(device))
        except (OSError, RuntimeError, KeyError, ValueError, EOFError) as exc:
            raise SeparationUnavailable(
                f"Could not load {LABEL} ({filename}). Check the Zenodo download and PyTorch setup in the README. "
                "Use Live Mix or Live Studio without a model."
            ) from exc

    window = torch.hann_window(4096, device=device)

    @torch.inference_mode()
    def separate(audio: np.ndarray) -> dict[str, np.ndarray]:
        wave = torch.as_tensor(audio, device=device, dtype=torch.float32)
        spectrum = torch.stft(wave, 4096, hop_length=1024, window=window, return_complex=True)
        magnitude = spectrum.abs().permute(2, 0, 1)
        masks = torch.stack([model(magnitude) for model in models]).permute(0, 2, 3, 1)
        # Preserve unassigned bins in Other; never invent an instrument for them.
        masks[tuple(CHECKPOINTS).index("other")] += 1e-8
        parts = spectrum * (masks / masks.sum(dim=0))
        signals = torch.istft(
            parts.flatten(0, 1), 4096, hop_length=1024, window=window, length=wave.shape[1]
        ).reshape(len(models), 2, -1)
        return dict(zip(CHECKPOINTS, signals.cpu().numpy()))

    return LiveWindow(separate, tuple(CHECKPOINTS), SAMPLE_RATE, WINDOW_SECONDS, LABEL)
