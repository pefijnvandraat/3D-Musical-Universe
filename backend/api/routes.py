"""REST endpoints under /api."""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from config import SUPPORTED_EXTENSIONS, Settings
from models.schemas import BridgeInfo, HealthInfo, LiveAIInfo, ModelInfo, TrackInfo
from processing import audio_io
from processing.jobs import JobManager
from separation.base import Separator

router = APIRouter(prefix="/api")

FRIENDLY_FORMATS = "MP3, WAV, FLAC, OGG, OPUS, M4A, AAC or AIFF"
CHUNK_BYTES = 1024 * 1024


def _settings(request: Request) -> Settings:
    return request.app.state.settings


def _jobs(request: Request) -> JobManager:
    return request.app.state.jobs


def _separator(request: Request) -> Separator:
    return request.app.state.separator


def _extension(name: str) -> str:
    return Path(name).suffix.lower().lstrip(".")


@router.get("/health", response_model=HealthInfo)
def health(request: Request) -> HealthInfo:
    settings = _settings(request)
    separator = _separator(request)
    models = separator.models()
    live_spec = next((m for m in models if m.id == settings.live_model), None)
    ai_available = separator.available() and live_spec is not None
    bridge = request.app.state.bridge.status()
    return HealthInfo(
        status="ok",
        device=separator.device(),
        device_name=separator.device_name(),
        demucs_available=separator.available(),
        ffmpeg_available=audio_io.ffmpeg_available(),
        models=[
            ModelInfo(id=m.id, label=m.label, stems=list(m.stems), description=m.description)
            for m in models
        ],
        default_model=settings.default_model,
        max_upload_mb=settings.max_upload_mb,
        supported_extensions=list(SUPPORTED_EXTENSIONS),
        live_ai=LiveAIInfo(
            available=ai_available,
            model=settings.live_model,
            model_label=live_spec.label if live_spec else settings.live_model,
            reason=None
            if ai_available
            else "The AI model is not installed on the server."
            if not separator.available()
            else f'The Live AI model "{settings.live_model}" is not known to the server.',
        ),
        bridge=BridgeInfo(
            available=bridge.available,
            reason=bridge.reason,
            simulated=bridge.simulated,
            asio=bridge.asio,
            host_apis=bridge.host_apis,
        ),
    )


@router.get("/tracks", response_model=list[TrackInfo])
def list_tracks(request: Request) -> list[TrackInfo]:
    jobs = _jobs(request)
    return [jobs.to_info(job) for job in jobs.list()]


@router.post("/tracks", response_model=TrackInfo)
async def upload_track(
    request: Request,
    file: UploadFile = File(...),
    model: str | None = Form(default=None),
) -> TrackInfo:
    settings = _settings(request)
    jobs = _jobs(request)
    separator = _separator(request)
    filename = Path(file.filename or "upload").name or "upload"
    ext = _extension(filename)
    content_type = (file.content_type or "").lower()
    if ext not in SUPPORTED_EXTENSIONS and not content_type.startswith("audio/"):
        kind = f".{ext} files are" if ext else "This file is"
        raise HTTPException(415, f"{kind} not supported. Please upload an audio file such as {FRIENDLY_FORMATS}.")

    model_id = model or settings.default_model
    if model_id not in {m.id for m in separator.models()}:
        raise HTTPException(400, f'Unknown separation model "{model_id}".')
    if not separator.available():
        raise HTTPException(
            503,
            "The AI separation model is not installed on the server. "
            "Install the backend requirements as described in the README.",
        )

    upload_path = jobs.uploads_dir / f"{uuid.uuid4().hex}.{ext or 'bin'}"
    digest = hashlib.sha256()
    size = 0
    try:
        with upload_path.open("wb") as out:
            while chunk := await file.read(CHUNK_BYTES):
                size += len(chunk)
                if size > settings.max_upload_bytes:
                    raise HTTPException(
                        413, f'"{filename}" is larger than the {settings.max_upload_mb} MB upload limit.'
                    )
                digest.update(chunk)
                out.write(chunk)
        if size == 0:
            raise HTTPException(400, f'"{filename}" is empty. Please choose a music file that contains audio.')
        try:
            info = await run_in_threadpool(audio_io.probe, upload_path, filename)
        except audio_io.AudioDecodeError as exc:
            message = str(exc)
            if not audio_io.ffmpeg_available():
                message += " Installing FFmpeg on the server adds support for more formats."
            raise HTTPException(422, message) from exc
        if info.duration > settings.max_duration_seconds:
            minutes = settings.max_duration_seconds / 60
            raise HTTPException(
                413,
                f'"{filename}" is {info.duration / 60:.1f} minutes long. '
                f"Songs up to {minutes:g} minutes can be separated.",
            )
    except BaseException:
        upload_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    job = jobs.submit(upload_path, filename, model_id, digest.hexdigest())
    return jobs.to_info(job)


def _get_job_or_404(request: Request, track_id: str):
    job = _jobs(request).get(track_id)
    if job is None:
        raise HTTPException(404, "This track was not found. It may have been removed from the cache.")
    return job


@router.get("/tracks/{track_id}", response_model=TrackInfo)
def get_track(request: Request, track_id: str) -> TrackInfo:
    return _jobs(request).to_info(_get_job_or_404(request, track_id))


@router.post("/tracks/{track_id}/cancel", response_model=TrackInfo)
def cancel_track(request: Request, track_id: str) -> TrackInfo:
    _get_job_or_404(request, track_id)
    job = _jobs(request).cancel(track_id)
    assert job is not None
    return _jobs(request).to_info(job)


@router.delete("/tracks/{track_id}", status_code=204)
def delete_track(request: Request, track_id: str) -> None:
    _get_job_or_404(request, track_id)
    _jobs(request).delete(track_id)


@router.get("/tracks/{track_id}/stems/{stem_file}")
def get_stem(request: Request, track_id: str, stem_file: str) -> FileResponse:
    job = _get_job_or_404(request, track_id)
    name = stem_file[:-5] if stem_file.endswith(".flac") else None
    if job.status != "completed" or name not in job.stems:
        raise HTTPException(404, "This stem is not available.")
    path = _jobs(request).stem_path(track_id, name)
    if not path.is_file():
        raise HTTPException(404, "This stem is missing from the cache. Upload the song again to rebuild it.")
    return FileResponse(
        path,
        media_type="audio/flac",
        filename=f"{name}.flac",
        content_disposition_type="inline",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )
