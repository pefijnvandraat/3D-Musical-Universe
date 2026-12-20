"""Separation jobs: queueing, progress, cancellation and the on-disk stem cache.

Layout of the cache folder:

    cache/
      uploads/            temporary upload files
      <track id>/
        meta.json         track description (written last, atomically)
        source.<ext>      the uploaded file while it is being processed
        stems/<name>.flac separated stems, 44.1 kHz, 16-bit FLAC

The track id is derived from the file's SHA-256 and the model, so uploading
the same song again with the same model returns the cached stems instantly.
"""

from __future__ import annotations

import hashlib
import json
import logging
import queue
import shutil
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from config import Settings, log_text
from models.schemas import FoldedStem, StemInfo, TrackInfo
from separation.base import SeparationCancelled, SeparationUnavailable, Separator

from . import audio_io
from .stem_postprocess import (
    STEM_LABELS,
    fold_unreliable_stems,
    match_lengths,
    ordered,
    prevent_clipping,
)

log = logging.getLogger("mu3d.jobs")

#: Bump when post-processing changes so old cache entries are not reused.
PIPELINE_VERSION = "1"
UPLOADS_DIR = "uploads"
ACTIVE = ("queued", "processing")


def title_from_filename(name: str) -> str:
    stem = Path(name).stem if "." in name else name
    cleaned = stem.replace("_", " ").strip()
    return cleaned or "Untitled track"


def make_track_id(file_digest: str, model: str) -> str:
    return hashlib.sha256(f"{file_digest}:{model}:{PIPELINE_VERSION}".encode()).hexdigest()[:20]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class Job:
    id: str
    filename: str
    model: str
    status: str = "queued"
    progress: float = 0.0
    stage: str = "Waiting for the AI model"
    created_at: str = field(default_factory=_now)
    duration: float | None = None
    sample_rate: int | None = None
    stems: list[str] = field(default_factory=list)
    folded: list[dict[str, str]] = field(default_factory=list)
    analysis: dict[str, dict[str, float]] = field(default_factory=dict)
    error: str | None = None
    cached: bool = False
    processing_seconds: float | None = None
    source_path: Path | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event)

    @property
    def title(self) -> str:
        return title_from_filename(self.filename)


class JobManager:
    def __init__(self, settings: Settings, separator: Separator) -> None:
        self.settings = settings
        self.separator = separator
        self._jobs: dict[str, Job] = {}
        self._lock = threading.RLock()
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._thread: threading.Thread | None = None
        self.separations_run = 0
        settings.cache_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self._load_cache()

    # -- paths ------------------------------------------------------------

    @property
    def uploads_dir(self) -> Path:
        return self.settings.cache_dir / UPLOADS_DIR

    def track_dir(self, track_id: str) -> Path:
        return self.settings.cache_dir / track_id

    def stem_path(self, track_id: str, name: str) -> Path:
        return self.track_dir(track_id) / "stems" / f"{name}.flac"

    # -- lifecycle --------------------------------------------------------

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._worker, name="mu3d-separation", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 10.0) -> None:
        with self._lock:
            for job in self._jobs.values():
                if job.status in ACTIVE:
                    job.cancel_event.set()
        self._queue.put(None)
        if self._thread:
            self._thread.join(timeout)
            self._thread = None

    def _load_cache(self) -> None:
        for entry in self.settings.cache_dir.iterdir():
            if not entry.is_dir() or entry.name == UPLOADS_DIR:
                continue
            meta_path = entry / "meta.json"
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                job = Job(
                    id=meta["id"],
                    filename=meta["filename"],
                    model=meta["model"],
                    status="completed",
                    progress=1.0,
                    stage="Done",
                    created_at=meta["created_at"],
                    duration=meta["duration"],
                    sample_rate=meta["sample_rate"],
                    stems=list(meta["stems"]),
                    folded=list(meta.get("folded", [])),
                    analysis=dict(meta.get("analysis", {})),
                    cached=True,
                    processing_seconds=meta.get("processing_seconds"),
                )
                if job.id != entry.name or not all(self.stem_path(job.id, s).is_file() for s in job.stems):
                    raise ValueError("incomplete cache entry")
                self._jobs[job.id] = job
            except Exception:
                # Leftovers from an interrupted run: remove so the song is processed again.
                log.info("Removing incomplete cache entry %s", entry.name)
                shutil.rmtree(entry, ignore_errors=True)
        for leftover in self.uploads_dir.glob("*"):
            leftover.unlink(missing_ok=True)

    # -- public API -------------------------------------------------------

    def submit(self, upload_path: Path, filename: str, model: str, file_digest: str) -> Job:
        track_id = make_track_id(file_digest, model)
        with self._lock:
            existing = self._jobs.get(track_id)
            if existing and existing.status == "completed":
                upload_path.unlink(missing_ok=True)
                existing.cached = True
                return existing
            if existing and existing.status in ACTIVE:
                upload_path.unlink(missing_ok=True)
                return existing
            directory = self.track_dir(track_id)
            shutil.rmtree(directory, ignore_errors=True)
            directory.mkdir(parents=True)
            source = directory / f"source{upload_path.suffix.lower()}"
            shutil.move(str(upload_path), source)
            job = Job(id=track_id, filename=filename, model=model, source_path=source)
            self._jobs[track_id] = job
            self._queue.put(track_id)
            log.info("Queued track %s (model %s)", track_id, model)
            return job

    def get(self, track_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(track_id)

    def list(self) -> list[Job]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)

    def cancel(self, track_id: str) -> Job | None:
        with self._lock:
            job = self._jobs.get(track_id)
            if not job or job.status not in ACTIVE:
                return job
            job.cancel_event.set()
            if job.status == "queued":
                self._finish_cancelled(job)
            else:
                job.stage = "Cancelling"
            return job

    def delete(self, track_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(track_id)
            if not job:
                return False
            if job.status in ACTIVE:
                self.cancel(track_id)
            if job.status != "processing":
                self._jobs.pop(track_id, None)
                shutil.rmtree(self.track_dir(track_id), ignore_errors=True)
            return True

    def to_info(self, job: Job) -> TrackInfo:
        with self._lock:
            return TrackInfo(
                id=job.id,
                filename=job.filename,
                title=job.title,
                status=job.status,  # type: ignore[arg-type]
                progress=round(job.progress, 4),
                stage=job.stage,
                model=job.model,
                duration=job.duration,
                sample_rate=job.sample_rate,
                stems=[
                    StemInfo(
                        name=name,
                        kind=name,
                        label=STEM_LABELS.get(name, name.title()),
                        url=f"/api/tracks/{job.id}/stems/{name}.flac",
                    )
                    for name in job.stems
                ]
                if job.status == "completed"
                else [],
                folded=[FoldedStem(**f) for f in job.folded],
                error=job.error,
                cached=job.cached,
                created_at=job.created_at,
                processing_seconds=job.processing_seconds,
            )

    # -- worker -----------------------------------------------------------

    def _update(self, job: Job, **changes: object) -> None:
        with self._lock:
            for key, value in changes.items():
                setattr(job, key, value)

    def _check_cancelled(self, job: Job) -> None:
        if job.cancel_event.is_set():
            raise SeparationCancelled()

    def _finish_cancelled(self, job: Job) -> None:
        job.status = "cancelled"
        job.stage = "Cancelled"
        job.progress = 0.0
        shutil.rmtree(self.track_dir(job.id), ignore_errors=True)

    def _worker(self) -> None:
        while True:
            track_id = self._queue.get()
            if track_id is None:
                return
            job = self.get(track_id)
            if job is None or job.status != "queued":
                continue
            self._process(job)

    def _process(self, job: Job) -> None:
        started = time.perf_counter()
        self._update(job, status="processing", stage="Reading the audio file", progress=0.01)
        try:
            assert job.source_path is not None
            audio = audio_io.decode(job.source_path, job.filename)
            sample_rate = audio_io.TARGET_SAMPLE_RATE
            self._check_cancelled(job)
            self._update(job, stage="Separating instruments", progress=0.03)

            def on_progress(fraction: float) -> None:
                self._update(job, progress=0.03 + 0.92 * max(0.0, min(1.0, fraction)))

            stems = self.separator.separate(audio, sample_rate, job.model, on_progress, job.cancel_event.is_set)
            self.separations_run += 1
            self._check_cancelled(job)

            self._update(job, stage="Checking which instruments were found", progress=0.96)
            stems = match_lengths(stems, audio.shape[1])
            stems, folded, stats = fold_unreliable_stems(
                stems,
                audio,
                sample_rate,
                self.settings.min_optional_stem_db,
                self.settings.min_optional_stem_activity,
            )
            stems, _ = prevent_clipping(stems)

            self._update(job, stage="Saving stems", progress=0.97)
            names = ordered(list(stems))
            for name in names:
                self._check_cancelled(job)
                audio_io.write_flac(self.stem_path(job.id, name), stems[name], sample_rate)

            elapsed = time.perf_counter() - started
            with self._lock:
                job.stems = names
                job.folded = [{"name": f.name, "into": f.into, "reason": f.reason} for f in folded]
                job.analysis = {
                    n: {"relative_db": round(s.relative_db, 2), "activity": round(s.activity, 3)}
                    for n, s in stats.items()
                }
                job.duration = audio.shape[1] / sample_rate
                job.sample_rate = sample_rate
                job.processing_seconds = round(elapsed, 2)
            self._write_meta(job)
            if job.source_path:
                job.source_path.unlink(missing_ok=True)
                job.source_path = None
            self._update(job, status="completed", stage="Done", progress=1.0)
            log.info(
                "Separated track %s: %.1f s of audio in %.1f s, stems=%s, folded=%s",
                job.id,
                job.duration,
                elapsed,
                ",".join(names),
                ",".join(f.name for f in folded) or "none",
            )
        except SeparationCancelled:
            with self._lock:
                self._finish_cancelled(job)
            log.info("Cancelled track %s", job.id)
        except (audio_io.AudioDecodeError, SeparationUnavailable) as exc:
            self._fail(job, str(exc))
        except Exception as exc:
            log.exception("Separation of track %s failed", job.id)
            self._fail(
                job,
                f"Separation failed unexpectedly ({type(exc).__name__}). The server log has the details.",
            )

    def _fail(self, job: Job, message: str) -> None:
        with self._lock:
            job.status = "failed"
            job.stage = "Failed"
            job.error = message
            shutil.rmtree(self.track_dir(job.id), ignore_errors=True)
        log.warning("Track %s failed: %s", job.id, log_text(message))

    def _write_meta(self, job: Job) -> None:
        meta = {
            "id": job.id,
            "filename": job.filename,
            "model": job.model,
            "created_at": job.created_at,
            "duration": job.duration,
            "sample_rate": job.sample_rate,
            "stems": job.stems,
            "folded": job.folded,
            "analysis": job.analysis,
            "processing_seconds": job.processing_seconds,
            "pipeline_version": PIPELINE_VERSION,
        }
        path = self.track_dir(job.id) / "meta.json"
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(meta, indent=2, ensure_ascii=True), encoding="utf-8")
        tmp.replace(path)
