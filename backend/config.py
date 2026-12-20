"""Runtime configuration, read from MU3D_* environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
REPO_DIR = BACKEND_DIR.parent

SUPPORTED_EXTENSIONS: tuple[str, ...] = (
    "mp3",
    "wav",
    "flac",
    "ogg",
    "oga",
    "opus",
    "m4a",
    "aac",
    "aif",
    "aiff",
    "webm",
    "wma",
)


def log_text(value: object) -> str:
    """Plain ASCII for log lines, so consoles without UTF-8 (cp1252) never fail on song names."""
    return str(value).encode("ascii", "backslashreplace").decode("ascii")


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number, got {raw!r}") from exc


def _env_int(name: str, default: int) -> int:
    return int(_env_float(name, float(default)))


def _env_path(name: str, default: Path) -> Path:
    raw = os.environ.get(name)
    return Path(raw).expanduser().resolve() if raw else default


@dataclass(frozen=True)
class Settings:
    cache_dir: Path = BACKEND_DIR / "cache"
    max_upload_mb: int = 200
    max_duration_seconds: float = 20 * 60
    default_model: str = "htdemucs_6s"
    #: "auto" picks CUDA, then Apple MPS, then CPU.
    device: str = "auto"
    #: CPU threads used by PyTorch. 0 lets PyTorch decide.
    torch_threads: int = 0
    #: Random time shifts per chunk (Demucs "shifts"). Higher is slower and slightly better.
    shifts: int = 1
    overlap: float = 0.25
    #: Optional extra stems (guitar, piano) quieter than this, relative to the
    #: full mix, are merged back into "other" because they are not reliable.
    min_optional_stem_db: float = -24.0
    #: ...or when they are audible in less than this fraction of the song.
    min_optional_stem_activity: float = 0.08
    cors_origins: tuple[str, ...] = field(
        default=(
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost:4173",
            "http://127.0.0.1:4173",
        )
    )
    #: When this folder exists the backend also serves the built web app.
    frontend_dist: Path = REPO_DIR / "frontend" / "dist"

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024


def load_settings() -> Settings:
    defaults = Settings()
    origins = os.environ.get("MU3D_CORS_ORIGINS")
    return Settings(
        cache_dir=_env_path("MU3D_CACHE_DIR", defaults.cache_dir),
        max_upload_mb=_env_int("MU3D_MAX_UPLOAD_MB", defaults.max_upload_mb),
        max_duration_seconds=_env_float("MU3D_MAX_DURATION_SECONDS", defaults.max_duration_seconds),
        default_model=os.environ.get("MU3D_DEFAULT_MODEL", defaults.default_model),
        device=os.environ.get("MU3D_DEVICE", defaults.device).lower(),
        torch_threads=_env_int("MU3D_TORCH_THREADS", defaults.torch_threads),
        shifts=_env_int("MU3D_SHIFTS", defaults.shifts),
        overlap=_env_float("MU3D_OVERLAP", defaults.overlap),
        min_optional_stem_db=_env_float("MU3D_MIN_OPTIONAL_STEM_DB", defaults.min_optional_stem_db),
        min_optional_stem_activity=_env_float(
            "MU3D_MIN_OPTIONAL_STEM_ACTIVITY", defaults.min_optional_stem_activity
        ),
        cors_origins=tuple(o.strip() for o in origins.split(",") if o.strip())
        if origins
        else defaults.cors_origins,
        frontend_dist=_env_path("MU3D_FRONTEND_DIST", defaults.frontend_dist),
    )
