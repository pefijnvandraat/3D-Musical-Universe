"""Binary message formats shared with frontend/src/audio/live/protocol.ts.

All numbers are little-endian. Audio is 32-bit float.

Browser -> service, live AI input block ("MU3A"):
    magic (4 bytes) | frames: uint32 | start_frame: float64 | interleaved stereo float32
Service -> browser, live AI result chunk ("MU3S"):
    magic | frames: uint32 | groups: uint32 | seq: uint32 | start_seconds: float64 | skipped_seconds: float64
    | planar float32: group 0 left, group 0 right, group 1 left, ...
Service -> browser, audio bridge block ("MU3B"):
    magic | channels: uint32 | frames: uint32 | seq: uint32 | interleaved float32
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

import numpy as np

AI_INPUT_MAGIC = b"MU3A"
AI_OUTPUT_MAGIC = b"MU3S"
BRIDGE_MAGIC = b"MU3B"

_AI_INPUT_HEADER = struct.Struct("<4sId")
_AI_OUTPUT_HEADER = struct.Struct("<4sIIIdd")
_BRIDGE_HEADER = struct.Struct("<4sIII")

#: Largest live AI input block accepted (about 1.4 s at 48 kHz); larger blocks are refused.
MAX_INPUT_FRAMES = 65536


class ProtocolError(ValueError):
    """A message does not follow the format above."""


@dataclass(frozen=True)
class InputBlock:
    start_frame: int
    #: (2, frames) float32
    samples: np.ndarray


def decode_input_block(data: bytes) -> InputBlock:
    if len(data) < _AI_INPUT_HEADER.size:
        raise ProtocolError("Audio block is too short.")
    magic, frames, start = _AI_INPUT_HEADER.unpack_from(data)
    if magic != AI_INPUT_MAGIC:
        raise ProtocolError("Unknown audio block format.")
    if frames == 0 or frames > MAX_INPUT_FRAMES:
        raise ProtocolError("Audio block has an invalid length.")
    if not np.isfinite(start) or start < 0 or start != int(start):
        raise ProtocolError("Audio block has an invalid start position.")
    body = memoryview(data)[_AI_INPUT_HEADER.size :]
    if len(body) != frames * 2 * 4:
        raise ProtocolError("Audio block size does not match its header.")
    samples = np.frombuffer(body, dtype="<f4").reshape(frames, 2).T.copy()
    np.nan_to_num(samples, copy=False, nan=0.0, posinf=0.0, neginf=0.0)
    return InputBlock(int(start), samples)


def encode_input_block(start_frame: int, samples: np.ndarray) -> bytes:
    """Test helper: the format the browser sends."""
    frames = samples.shape[1]
    body = np.ascontiguousarray(samples.T, dtype="<f4").tobytes()
    return _AI_INPUT_HEADER.pack(AI_INPUT_MAGIC, frames, float(start_frame)) + body


def encode_output_chunk(seq: int, start_seconds: float, skipped_seconds: float, groups: np.ndarray) -> bytes:
    """`groups` has shape (groups, 2, frames)."""
    count, channels, frames = groups.shape
    if channels != 2:
        raise ValueError("Each group must be stereo")
    header = _AI_OUTPUT_HEADER.pack(AI_OUTPUT_MAGIC, frames, count, seq, start_seconds, skipped_seconds)
    return header + np.ascontiguousarray(groups, dtype="<f4").tobytes()


def decode_output_chunk(data: bytes) -> tuple[int, float, float, np.ndarray]:
    """Test helper: returns (seq, start_seconds, skipped_seconds, groups)."""
    magic, frames, count, seq, start, skipped = _AI_OUTPUT_HEADER.unpack_from(data)
    if magic != AI_OUTPUT_MAGIC:
        raise ProtocolError("Unknown chunk format.")
    body = np.frombuffer(memoryview(data)[_AI_OUTPUT_HEADER.size :], dtype="<f4")
    return seq, start, skipped, body.reshape(count, 2, frames)


def encode_bridge_block(seq: int, samples: np.ndarray) -> bytes:
    """`samples` has shape (channels, frames); sent interleaved."""
    channels, frames = samples.shape
    header = _BRIDGE_HEADER.pack(BRIDGE_MAGIC, channels, frames, seq)
    return header + np.ascontiguousarray(samples.T, dtype="<f4").tobytes()


def decode_bridge_block(data: bytes) -> tuple[int, np.ndarray]:
    """Test helper: returns (seq, samples with shape (channels, frames))."""
    magic, channels, frames, seq = _BRIDGE_HEADER.unpack_from(data)
    if magic != BRIDGE_MAGIC:
        raise ProtocolError("Unknown bridge block format.")
    body = np.frombuffer(memoryview(data)[_BRIDGE_HEADER.size :], dtype="<f4")
    return seq, body.reshape(frames, channels).T
