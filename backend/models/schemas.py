"""API data shapes. They mirror frontend/src/api/separationApi.ts."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel

JobStatus = Literal["queued", "processing", "completed", "failed", "cancelled"]


class StemInfo(BaseModel):
    name: str
    kind: str
    label: str
    url: str


class FoldedStem(BaseModel):
    name: str
    into: str
    reason: str


class TrackInfo(BaseModel):
    id: str
    filename: str
    title: str
    status: JobStatus
    progress: float
    stage: str
    model: str
    duration: float | None
    sample_rate: int | None
    stems: list[StemInfo]
    folded: list[FoldedStem]
    error: str | None
    cached: bool
    created_at: str
    processing_seconds: float | None


class ModelInfo(BaseModel):
    id: str
    label: str
    stems: list[str]
    description: str


class LiveAIInfo(BaseModel):
    available: bool
    model: str
    model_label: str
    reason: str | None


class BridgeInfo(BaseModel):
    available: bool
    reason: str | None
    simulated: bool
    asio: bool
    host_apis: list[str]


class HealthInfo(BaseModel):
    status: Literal["ok"]
    device: str
    device_name: str
    demucs_available: bool
    ffmpeg_available: bool
    models: list[ModelInfo]
    default_model: str
    max_upload_mb: int
    supported_extensions: list[str]
    live_ai: LiveAIInfo
    bridge: BridgeInfo
