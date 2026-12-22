"""Near-real-time separation of a live stereo input, one window at a time.

Open-Unmix HQ uses future context, so the input is cut into overlapping windows:

    every `hop` seconds the newest `window` seconds are separated, and only the
    part that ends `margin` seconds before the window end is kept.

The kept parts follow each other without gaps or overlap, so the browser can
play them back to back on one timeline. The margin gives the model some
context on both sides of every kept part.

Real time is kept by these rules:

* the input is held in a ring buffer of fixed size (one window plus two hops);
  older audio is overwritten, so memory never grows with the session length;
* when separation falls behind, the next job uses the NEWEST complete hop and
  the hops in between are skipped (reported as `skipped_seconds`) instead of
  queuing up and drifting further behind;
* input blocks that overlap audio already received are trimmed, and missing
  audio (blocks the browser dropped) is filled with silence.
"""

from __future__ import annotations

import math
import threading
import time
from dataclasses import dataclass
from typing import Callable

import numpy as np

#: Separates a stereo window at the model sample rate into named stereo stems of the same length.
WindowFn = Callable[[np.ndarray], dict[str, np.ndarray]]
Resampler = Callable[[np.ndarray, int, int], np.ndarray]


@dataclass(frozen=True)
class StreamPlan:
    input_rate: int
    model_rate: int
    window_seconds: float
    hop_seconds: float
    margin_seconds: float

    @property
    def window_frames(self) -> int:
        return round(self.window_seconds * self.input_rate)

    @property
    def hop_frames(self) -> int:
        return round(self.hop_seconds * self.input_rate)

    @property
    def margin_frames(self) -> int:
        return round(self.margin_seconds * self.input_rate)

    def delay_seconds(self, forward_seconds: float) -> float:
        """Time from a sound arriving to its separated part being due in the browser, with a safety allowance."""
        return self.hop_seconds + self.margin_seconds + 1.5 * forward_seconds + 0.35


def choose_hop(forward_seconds: float, window_seconds: float, margin_seconds: float, minimum: float = 1.0) -> float | None:
    """Shortest hop (in 0.25 s steps) that leaves 30 % headroom over one separation, or None when none fits."""
    hop = max(minimum, math.ceil((forward_seconds * 1.3 + 0.1) * 4) / 4)
    if hop > window_seconds - margin_seconds - 0.5:
        return None
    return hop


@dataclass(frozen=True)
class Job:
    seq: int
    #: Input frame just after the window's last sample.
    end_frame: int
    #: (2, window_frames) at the input rate.
    window: np.ndarray
    #: Input frames skipped because separation fell behind.
    skipped_frames: int


@dataclass(frozen=True)
class Chunk:
    seq: int
    #: Start of the kept part on the input timeline (seconds since the first input frame).
    start_seconds: float
    skipped_seconds: float
    #: (groups, 2, frames) at the model rate. Group 0 is the input itself, then one group per source.
    groups: np.ndarray
    forward_seconds: float


def linear_resample(x: np.ndarray, from_rate: int, to_rate: int) -> np.ndarray:
    """Fallback resampler (linear interpolation) used when julius is not installed."""
    if from_rate == to_rate:
        return x
    n_out = round(x.shape[-1] * to_rate / from_rate)
    positions = np.arange(n_out) * (from_rate / to_rate)
    index = np.minimum(np.floor(positions).astype(np.int64), x.shape[-1] - 1)
    nxt = np.minimum(index + 1, x.shape[-1] - 1)
    frac = (positions - index).astype(np.float32)
    return (x[..., index] * (1 - frac) + x[..., nxt] * frac).astype(np.float32)


def julius_resample(x: np.ndarray, from_rate: int, to_rate: int) -> np.ndarray:
    if from_rate == to_rate:
        return x
    try:
        import julius
        import torch
    except ImportError:
        return linear_resample(x, from_rate, to_rate)
    g = math.gcd(from_rate, to_rate)
    out = julius.resample_frac(torch.from_numpy(np.ascontiguousarray(x)), from_rate // g, to_rate // g)
    return out.numpy().astype(np.float32)


class StreamingSeparator:
    def __init__(
        self,
        window_fn: WindowFn,
        sources: tuple[str, ...],
        plan: StreamPlan,
        resample: Resampler = julius_resample,
    ) -> None:
        if plan.hop_frames <= 0 or plan.hop_frames + plan.margin_frames > plan.window_frames:
            raise ValueError("The hop plus the margin must fit inside the window")
        self.plan = plan
        self.sources = sources
        self._window_fn = window_fn
        self._resample = resample
        self.capacity = plan.window_frames + 2 * plan.hop_frames
        self._ring = np.zeros((2, self.capacity), dtype=np.float32)
        #: Input frame index just after the newest received sample.
        self._end = 0
        self._next_job_end = plan.hop_frames + plan.margin_frames
        self._seq = 0
        self._lock = threading.Lock()
        self.received_frames = 0
        self.filled_frames = 0
        self.trimmed_frames = 0
        self.skipped_frames = 0

    @property
    def end_frame(self) -> int:
        return self._end

    def _write(self, block: np.ndarray) -> None:
        n = block.shape[1]
        if n >= self.capacity:
            block = block[:, -self.capacity :]
            self._end += n - self.capacity
            n = self.capacity
        start = self._end % self.capacity
        first = min(n, self.capacity - start)
        self._ring[:, start : start + first] = block[:, :first]
        if first < n:
            self._ring[:, : n - first] = block[:, first:]
        self._end += n

    def _read(self, start: int, end: int) -> np.ndarray:
        """Frames [start, end); anything before frame 0 or no longer in the ring reads as silence."""
        out = np.zeros((2, end - start), dtype=np.float32)
        lo = max(start, 0, self._end - self.capacity)
        hi = min(end, self._end)
        if hi <= lo:
            return out
        a = lo % self.capacity
        n = hi - lo
        first = min(n, self.capacity - a)
        out[:, lo - start : lo - start + first] = self._ring[:, a : a + first]
        if first < n:
            out[:, lo - start + first : hi - start] = self._ring[:, : n - first]
        return out

    def push(self, start_frame: int, samples: np.ndarray) -> None:
        """Adds a stereo block that starts at `start_frame` on the input timeline."""
        if samples.ndim != 2 or samples.shape[0] != 2:
            raise ValueError("Expected a (2, frames) block")
        with self._lock:
            self.received_frames += samples.shape[1]
            if start_frame < self._end:
                overlap = self._end - start_frame
                self.trimmed_frames += min(overlap, samples.shape[1])
                samples = samples[:, overlap:]
                start_frame = self._end
                if samples.shape[1] == 0:
                    return
            gap = start_frame - self._end
            if gap > 0:
                self.filled_frames += gap
                self._write(np.zeros((2, min(gap, self.capacity)), dtype=np.float32))
                self._end = start_frame
            self._write(samples.astype(np.float32, copy=False))

    def take_job(self) -> Job | None:
        """The newest complete hop, or None when the next hop is not complete yet."""
        with self._lock:
            if self._end < self._next_job_end:
                return None
            hop = self.plan.hop_frames
            behind = (self._end - self._next_job_end) // hop
            end = self._next_job_end + behind * hop
            skipped = behind * hop
            self.skipped_frames += skipped
            self._next_job_end = end + hop
            self._seq += 1
            return Job(self._seq, end, self._read(end - self.plan.window_frames, end), skipped)

    def process(self, job: Job) -> Chunk:
        plan = self.plan
        window = self._resample(job.window, plan.input_rate, plan.model_rate)
        t0 = time.perf_counter()
        stems = self._window_fn(window)
        forward = time.perf_counter() - t0
        length = window.shape[1]
        hop = round(plan.hop_frames * plan.model_rate / plan.input_rate)
        margin = round(plan.margin_frames * plan.model_rate / plan.input_rate)
        region = slice(length - hop - margin, length - margin)
        groups = np.stack([window[:, region]] + [stems[name][:, region] for name in self.sources]).astype(np.float32)
        start = (job.end_frame - plan.hop_frames - plan.margin_frames) / plan.input_rate
        return Chunk(job.seq, start, job.skipped_frames / plan.input_rate, groups, forward)


class SeparationWorker:
    """Runs separation jobs on a background thread and hands each chunk to `deliver`."""

    def __init__(self, separator: StreamingSeparator, deliver: Callable[[Chunk], None], on_error: Callable[[BaseException], None]) -> None:
        self._separator = separator
        self._deliver = deliver
        self._on_error = on_error
        self._wake = threading.Event()
        self._running = False
        self._thread: threading.Thread | None = None
        self.forward_seconds: list[float] = []

    def start(self) -> None:
        self._running = True
        self._thread = threading.Thread(target=self._loop, name="live-ai", daemon=True)
        self._thread.start()

    def notify(self) -> None:
        self._wake.set()

    def stop(self, timeout: float = 15.0) -> None:
        self._running = False
        self._wake.set()
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout)

    def _loop(self) -> None:
        while self._running:
            job = self._separator.take_job()
            if job is None:
                self._wake.wait(0.05)
                self._wake.clear()
                continue
            try:
                chunk = self._separator.process(job)
            except BaseException as exc:  # model errors end the session with a message
                self._running = False
                self._on_error(exc)
                return
            self.forward_seconds = (self.forward_seconds + [chunk.forward_seconds])[-20:]
            if self._running:
                self._deliver(chunk)
