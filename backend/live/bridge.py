"""Local audio bridge: reads every input channel of an audio interface on this computer.

Browsers on Windows give a web page at most two input channels, so an
interface with 8 or 18 inputs cannot be shown channel by channel from the
browser alone. The bridge opens the interface through PortAudio
(python-sounddevice) inside the local service and streams the raw channels to
the browser on the same computer over a WebSocket.

* It starts only when the user presses Start in Live Studio, and stops when
  the page sends "stop", closes the connection, or the device fails.
* Audio is kept in memory for a moment and never written to disk or sent
  anywhere else. The queue has a fixed size; when the browser cannot keep up
  the oldest blocks are dropped and counted.
* A simulated 8-channel interface with fixed test signals exists for tests and
  demonstrations. It is listed only when MU3D_BRIDGE_SIMULATED=1 and is always
  labelled as simulated.
"""

from __future__ import annotations

import logging
import math
import os
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable

import numpy as np

from config import Settings, log_text

log = logging.getLogger("mu3d.bridge")

SIMULATED_ID = "simulated"
SIMULATED_RATE = 48000
SIMULATED_BLOCK = 960
SIMULATED_CHANNELS = (
    "Vocal mic",
    "Drums",
    "Bass DI",
    "Guitar",
    "Keys left",
    "Keys right",
    "Strings",
    "Room mic",
)
#: Highest channel count the bridge streams.
MAX_CHANNELS = 32

BlockCallback = Callable[[np.ndarray], None]


class BridgeUnavailable(Exception):
    """The bridge cannot run; the message is shown to the user."""


@dataclass(frozen=True)
class BridgeDevice:
    id: str
    name: str
    host_api: str
    channels: int
    sample_rate: float
    simulated: bool = False
    channel_names: tuple[str, ...] | None = None

    def to_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "hostApi": self.host_api,
            "channels": self.channels,
            "sampleRate": self.sample_rate,
            "simulated": self.simulated,
            "channelNames": list(self.channel_names) if self.channel_names else None,
        }


class LinearResampler:
    """Streaming linear-interpolation resampler that keeps its position between blocks."""

    def __init__(self, channels: int, in_rate: float, out_rate: float) -> None:
        self.channels = channels
        self.step = in_rate / out_rate
        self.passthrough = abs(in_rate - out_rate) < 1e-9
        self._pos = 1.0
        self._last = np.zeros((channels, 1), dtype=np.float32)

    def process(self, block: np.ndarray) -> np.ndarray:
        if self.passthrough:
            return block.astype(np.float32, copy=False)
        n = block.shape[1]
        if n == 0:
            return np.zeros((self.channels, 0), dtype=np.float32)
        x = np.concatenate([self._last, block], axis=1)
        ts = np.arange(self._pos, n, self.step)
        if ts.size:
            i = np.floor(ts).astype(np.int64)
            frac = (ts - i).astype(np.float32)
            out = x[:, i] * (1 - frac) + x[:, i + 1] * frac
            self._pos = float(ts[-1] + self.step - n)
        else:
            out = np.zeros((self.channels, 0), dtype=np.float32)
            self._pos -= n
        self._last = block[:, -1:].astype(np.float32)
        return out.astype(np.float32)


def simulated_block(start: int, frames: int, channels: int, rate: int = SIMULATED_RATE) -> np.ndarray:
    """Deterministic test signals, one recognisable instrument-like part per channel."""
    t = (start + np.arange(frames)) / rate
    out = np.zeros((channels, frames), dtype=np.float32)
    beat = t % 0.5
    bar = (t // 2).astype(np.int64)
    for ch in range(channels):
        role = ch % len(SIMULATED_CHANNELS)
        if role == 0:  # vocal: 440 Hz with vibrato, sung phrases of 2 s with 0.5 s rests
            phase = 2 * np.pi * 440 * t + 0.6 * np.sin(2 * np.pi * 5 * t)
            gate = ((t % 2.5) < 2.0).astype(np.float32)
            sig = 0.35 * np.sin(phase) * gate
        elif role == 1:  # drums: kick thump every 0.5 s plus a short click
            sig = 0.8 * np.sin(2 * np.pi * 60 * beat) * np.exp(-beat * 18) + 0.2 * np.sin(2 * np.pi * 3100 * beat) * np.exp(-beat * 120)
        elif role == 2:  # bass: notes change every 2 s
            notes = np.array([55.0, 73.42, 82.41, 65.41])
            f = notes[bar % 4]
            sig = 0.4 * np.sin(2 * np.pi * f * t) + 0.12 * np.sin(4 * np.pi * f * t)
        elif role == 3:  # guitar: strummed 196 Hz with harmonics, every second
            strum = t % 1.0
            sig = sum(0.25 / k * np.sin(2 * np.pi * 196 * k * t) for k in range(1, 6)) * np.exp(-strum * 2.5)
        elif role in (4, 5):  # keys: C major chord, a little louder on the left
            gain = 0.22 if role == 4 else 0.14
            sig = gain * (np.sin(2 * np.pi * 261.63 * t) + np.sin(2 * np.pi * 329.63 * t) + np.sin(2 * np.pi * 392.0 * t)) / 1.5
        elif role == 6:  # strings: slow swell on 523 and 659 Hz
            swell = 0.5 - 0.5 * np.cos(2 * np.pi * t / 4)
            sig = 0.25 * swell * (np.sin(2 * np.pi * 523.25 * t) + np.sin(2 * np.pi * 659.25 * t))
        else:  # room mic: quiet deterministic noise
            idx = (start + np.arange(frames)).astype(np.uint64)
            noise = ((idx * np.uint64(1103515245) + np.uint64(12345)) % np.uint64(65536)).astype(np.float32) / 32768 - 1
            sig = 0.02 * noise
        out[ch] = sig.astype(np.float32)
    return out


class _SimulatedInput:
    def __init__(self, channels: int, on_block: BlockCallback) -> None:
        self._channels = channels
        self._on_block = on_block
        self._running = True
        self._thread = threading.Thread(target=self._run, name="bridge-sim", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        start = time.perf_counter()
        frame = 0
        while self._running:
            due = start + frame / SIMULATED_RATE
            delay = due - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            if not self._running:
                break
            self._on_block(simulated_block(frame, SIMULATED_BLOCK, self._channels))
            frame += SIMULATED_BLOCK

    def close(self) -> None:
        self._running = False
        self._thread.join(2)


class _DeviceInput:
    def __init__(self, sd: Any, index: int, channels: int, rate: float, on_block: BlockCallback, on_status: Callable[[str], None]) -> None:
        def callback(indata: np.ndarray, frames: int, _time: Any, status: Any) -> None:
            if status:
                on_status(str(status))
            on_block(indata.T.copy())

        self._stream = sd.InputStream(
            device=index, channels=channels, samplerate=rate, dtype="float32", latency="low", callback=callback
        )
        self._stream.start()

    def close(self) -> None:
        try:
            self._stream.stop()
        finally:
            self._stream.close()


@dataclass
class BridgeStatus:
    available: bool
    reason: str | None = None
    simulated: bool = False
    asio: bool = False
    host_apis: list[str] = field(default_factory=list)


class AudioBridge:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._sd: Any = None
        self._error: str | None = None
        self._lock = threading.Lock()
        self.active_streams = 0

    def _sounddevice(self) -> Any:
        with self._lock:
            if self._sd is None and self._error is None:
                if self._settings.bridge_asio:
                    # Must be set before the first import; selects the ASIO-enabled PortAudio build.
                    os.environ.setdefault("SD_ENABLE_ASIO", "1")
                try:
                    import sounddevice

                    self._sd = sounddevice
                except (ImportError, OSError) as exc:
                    self._error = (
                        "The local audio bridge needs the python-sounddevice package. "
                        "Install it with: .venv\\Scripts\\python -m pip install sounddevice"
                    )
                    log.info("Audio bridge unavailable: %s", log_text(exc))
            return self._sd

    def status(self) -> BridgeStatus:
        if not self._settings.bridge_enabled:
            return BridgeStatus(False, "The local audio bridge is switched off (MU3D_BRIDGE=0).")
        simulated = self._settings.bridge_simulated
        sd = self._sounddevice()
        if sd is None:
            if simulated:
                return BridgeStatus(True, self._error, simulated=True)
            return BridgeStatus(False, self._error)
        apis = [api["name"] for api in sd.query_hostapis()]
        return BridgeStatus(True, None, simulated=simulated, asio="ASIO" in apis, host_apis=apis)

    def devices(self) -> list[BridgeDevice]:
        if not self._settings.bridge_enabled:
            raise BridgeUnavailable("The local audio bridge is switched off (MU3D_BRIDGE=0).")
        found: list[BridgeDevice] = []
        if self._settings.bridge_simulated:
            found.append(
                BridgeDevice(
                    SIMULATED_ID,
                    "Simulated 8-channel interface (test signals)",
                    "Simulation",
                    len(SIMULATED_CHANNELS),
                    SIMULATED_RATE,
                    simulated=True,
                    channel_names=SIMULATED_CHANNELS,
                )
            )
        sd = self._sounddevice()
        if sd is None:
            if found:
                return found
            raise BridgeUnavailable(self._error or "The local audio bridge is not available.")
        apis = sd.query_hostapis()
        for index, dev in enumerate(sd.query_devices()):
            channels = int(dev.get("max_input_channels", 0))
            if channels <= 0:
                continue
            found.append(
                BridgeDevice(
                    str(index),
                    str(dev.get("name", f"Input {index}")),
                    str(apis[dev["hostapi"]]["name"]) if 0 <= dev.get("hostapi", -1) < len(apis) else "",
                    min(channels, MAX_CHANNELS),
                    float(dev.get("default_samplerate", 48000) or 48000),
                )
            )
        return found

    def find(self, device_id: str) -> BridgeDevice:
        for dev in self.devices():
            if dev.id == device_id:
                return dev
        raise BridgeUnavailable("This input is no longer available. Refresh the list and choose it again.")

    def open(self, device: BridgeDevice, channels: int, on_block: BlockCallback, on_status: Callable[[str], None]) -> Any:
        if device.simulated:
            return _SimulatedInput(channels, on_block)
        sd = self._sounddevice()
        if sd is None:
            raise BridgeUnavailable(self._error or "The local audio bridge is not available.")
        try:
            return _DeviceInput(sd, int(device.id), channels, device.sample_rate, on_block, on_status)
        except Exception as exc:
            raise BridgeUnavailable(
                f'"{device.name}" could not be opened ({log_text(exc)[:160]}). It may be in use by another '
                "program in exclusive mode, or Windows may block microphone access for desktop apps "
                "(Settings > Privacy > Microphone)."
            ) from exc


def block_seconds(block: np.ndarray, rate: float) -> float:
    return block.shape[1] / rate if rate > 0 else 0.0


def clamp_channels(requested: Any, available: int) -> int:
    try:
        value = int(requested)
    except (TypeError, ValueError):
        value = available
    if not math.isfinite(value) or value < 1:
        value = 1
    return min(value, available, MAX_CHANNELS)
