from __future__ import annotations

import io
from dataclasses import replace
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from main import create_app
from tests.conftest import SR, FakeSeparator, make_song, upload, wait_for


def test_health_reports_engine_models_and_limits(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["demucs_available"] is True
    assert body["device"] == "cpu"
    assert body["default_model"] == "htdemucs_6s"
    assert {m["id"] for m in body["models"]} == {"htdemucs_6s", "htdemucs"}
    assert body["max_upload_mb"] == 200
    assert "mp3" in body["supported_extensions"] and "flac" in body["supported_extensions"]


def test_upload_separates_into_valid_aligned_stems(client: TestClient, song_wav: Path) -> None:
    response = upload(client, song_wav)
    assert response.status_code == 200, response.text
    created = response.json()
    assert created["status"] in ("queued", "processing", "completed")
    assert created["title"] == "Test Song"

    track = wait_for(client, created["id"])
    assert track["status"] == "completed", track
    assert track["progress"] == 1.0
    assert track["cached"] is False
    assert track["sample_rate"] == SR
    assert abs(track["duration"] - 3.0) < 1e-6
    assert track["processing_seconds"] is not None

    names = [s["name"] for s in track["stems"]]
    # The very faint guitar is merged into "other" and the user is told why.
    assert names == ["vocals", "drums", "bass", "piano", "other"]
    assert [f["name"] for f in track["folded"]] == ["guitar"]
    assert "guitar" in track["folded"][0]["reason"] and "Other instruments" in track["folded"][0]["reason"]
    assert {s["label"] for s in track["stems"]} >= {"Vocals", "Other instruments"}

    original, _ = sf.read(song_wav, dtype="float32", always_2d=True)
    total = np.zeros_like(original)
    for stem in track["stems"]:
        r = client.get(stem["url"])
        assert r.status_code == 200
        assert r.headers["content-type"] == "audio/flac"
        audio, sr = sf.read(io.BytesIO(r.content), dtype="float32", always_2d=True)
        assert sr == SR
        assert audio.shape == original.shape, "every stem must have exactly the length of the song"
        assert np.all(np.isfinite(audio))
        total += audio
    # Stems add back up to the original (within 16-bit rounding), so nothing was lost or shifted.
    assert np.max(np.abs(total - original)) < 5e-4


def test_mp3_upload_is_decoded_with_ffmpeg(client: TestClient, song_mp3: Path) -> None:
    created = upload(client, song_mp3, content_type="audio/mpeg").json()
    track = wait_for(client, created["id"])
    assert track["status"] == "completed", track
    # MP3 adds encoder padding; ffmpeg removes it, so the length stays close to 3 s.
    assert abs(track["duration"] - 3.0) < 0.05


def test_same_song_is_served_from_cache(client: TestClient, fake: FakeSeparator, song_wav: Path) -> None:
    first = wait_for(client, upload(client, song_wav).json()["id"])
    second = upload(client, song_wav).json()
    assert second["id"] == first["id"]
    assert second["status"] == "completed"
    assert second["cached"] is True
    assert fake.calls == 1, "a cached song must not be separated again"


def test_a_different_model_is_a_separate_cache_entry(client: TestClient, fake: FakeSeparator, song_wav: Path) -> None:
    six = wait_for(client, upload(client, song_wav).json()["id"])
    four = wait_for(client, upload(client, song_wav, model="htdemucs").json()["id"])
    assert six["id"] != four["id"]
    assert [s["name"] for s in four["stems"]] == ["vocals", "drums", "bass", "other"]
    assert four["folded"] == []
    assert fake.calls == 2


def test_cache_survives_a_restart(settings, song_wav: Path) -> None:  # type: ignore[no-untyped-def]
    with TestClient(create_app(settings, separator=FakeSeparator())) as c:
        track = wait_for(c, upload(c, song_wav).json()["id"])
    second_fake = FakeSeparator()
    with TestClient(create_app(settings, separator=second_fake)) as c:
        listed = c.get("/api/tracks").json()
        assert [t["id"] for t in listed] == [track["id"]]
        assert listed[0]["status"] == "completed" and listed[0]["cached"] is True
        assert c.get(listed[0]["stems"][0]["url"]).status_code == 200
        again = upload(c, song_wav).json()
        assert again["status"] == "completed"
    assert second_fake.calls == 0


def test_interrupted_cache_entries_are_cleaned_up(settings) -> None:  # type: ignore[no-untyped-def]
    broken = settings.cache_dir / "deadbeef"
    (broken / "stems").mkdir(parents=True)
    (broken / "stems" / "vocals.flac").write_bytes(b"partial")
    with TestClient(create_app(settings, separator=FakeSeparator())) as c:
        assert c.get("/api/tracks").json() == []
    assert not broken.exists()


def test_unsupported_file_type_is_rejected_with_a_clear_message(client: TestClient, tmp_path: Path) -> None:
    doc = tmp_path / "notes.txt"
    doc.write_text("not music")
    r = upload(client, doc, content_type="text/plain")
    assert r.status_code == 415
    assert r.json()["detail"].startswith(".txt files are not supported")
    assert "MP3" in r.json()["detail"]


def test_damaged_audio_file_is_rejected(client: TestClient, tmp_path: Path) -> None:
    bad = tmp_path / "broken.mp3"
    bad.write_bytes(np.random.default_rng(1).integers(0, 255, 50_000, dtype=np.uint8).tobytes())
    r = upload(client, bad, content_type="audio/mpeg")
    assert r.status_code == 422
    assert "could not be read as audio" in r.json()["detail"]
    assert client.get("/api/tracks").json() == []


def test_empty_file_is_rejected(client: TestClient, tmp_path: Path) -> None:
    empty = tmp_path / "empty.wav"
    empty.write_bytes(b"")
    r = upload(client, empty)
    assert r.status_code == 400
    assert "empty" in r.json()["detail"]


def test_file_over_the_size_limit_is_rejected(settings, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    small = replace(settings, max_upload_mb=1)
    big = tmp_path / "big.wav"
    sf.write(big, np.zeros((SR * 8, 2), dtype=np.float32), SR, subtype="PCM_16")  # about 1.4 MB
    with TestClient(create_app(small, separator=FakeSeparator())) as c:
        r = upload(c, big)
        assert r.status_code == 413
        assert "1 MB upload limit" in r.json()["detail"]
        assert list((small.cache_dir / "uploads").iterdir()) == []


def test_song_over_the_length_limit_is_rejected(settings, song_wav: Path) -> None:  # type: ignore[no-untyped-def]
    short = replace(settings, max_duration_seconds=2.0)
    with TestClient(create_app(short, separator=FakeSeparator())) as c:
        r = upload(c, song_wav)
        assert r.status_code == 413
        assert "minutes long" in r.json()["detail"]


def test_unknown_model_is_rejected(client: TestClient, song_wav: Path) -> None:
    r = upload(client, song_wav, model="not-a-model")
    assert r.status_code == 400
    assert "Unknown separation model" in r.json()["detail"]


def test_processing_can_be_cancelled(settings, song_wav: Path) -> None:  # type: ignore[no-untyped-def]
    slow = FakeSeparator(steps=200, step_seconds=0.02)
    with TestClient(create_app(settings, separator=slow)) as c:
        created = upload(c, song_wav).json()
        assert slow.started.wait(5)
        r = c.post(f"/api/tracks/{created['id']}/cancel")
        assert r.status_code == 200
        track = wait_for(c, created["id"])
        assert track["status"] == "cancelled"
        assert track["stems"] == []
        assert not (settings.cache_dir / created["id"]).exists()
        # Uploading again after a cancel starts a fresh job.
        slow.step_seconds = 0
        retry = wait_for(c, upload(c, song_wav).json()["id"])
        assert retry["status"] == "completed"


def test_progress_is_reported_while_separating(settings, song_wav: Path) -> None:  # type: ignore[no-untyped-def]
    slow = FakeSeparator(steps=40, step_seconds=0.02)
    with TestClient(create_app(settings, separator=slow)) as c:
        created = upload(c, song_wav).json()
        seen: list[float] = []
        while True:
            body = c.get(f"/api/tracks/{created['id']}").json()
            seen.append(body["progress"])
            if body["status"] == "completed":
                break
        assert seen == sorted(seen), "progress never goes backwards"
        assert any(0.1 < p < 0.9 for p in seen), "intermediate progress is visible"
        assert seen[-1] == 1.0


def test_stem_downloads_are_restricted_to_known_stems(client: TestClient, song_wav: Path) -> None:
    track = wait_for(client, upload(client, song_wav).json()["id"])
    base = f"/api/tracks/{track['id']}/stems"
    assert client.get(f"{base}/guitar.flac").status_code == 404  # folded into "other"
    assert client.get(f"{base}/meta.json").status_code == 404
    assert client.get(f"{base}/..%2Fmeta.json").status_code == 404
    assert client.get("/api/tracks/unknown/stems/vocals.flac").status_code == 404
    assert client.get("/api/tracks/unknown").status_code == 404


def test_deleting_a_track_removes_its_files(client: TestClient, settings, song_wav: Path) -> None:  # type: ignore[no-untyped-def]
    track = wait_for(client, upload(client, song_wav).json()["id"])
    assert client.delete(f"/api/tracks/{track['id']}").status_code == 204
    assert client.get(f"/api/tracks/{track['id']}").status_code == 404
    assert not (settings.cache_dir / track["id"]).exists()


def test_oversized_request_is_refused_before_upload(settings) -> None:  # type: ignore[no-untyped-def]
    with TestClient(create_app(replace(settings, max_upload_mb=1), separator=FakeSeparator())) as c:
        r = c.post(
            "/api/tracks",
            content=b"x" * 10,
            headers={"content-type": "multipart/form-data; boundary=x", "content-length": str(50 * 1024 * 1024)},
        )
        assert r.status_code == 413


def test_non_ascii_file_names_are_handled(client: TestClient, tmp_path: Path) -> None:
    path = tmp_path / "Café – Ünïcödé 日本.wav"
    sf.write(path, make_song(1.0).T, SR, subtype="PCM_16")
    track = wait_for(client, upload(client, path).json()["id"])
    assert track["status"] == "completed"
    assert track["title"] == "Café – Ünïcödé 日本"


def test_serves_built_web_app_with_module_script_type(settings, fake: FakeSeparator, tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>Music Universe 3D</title>", encoding="utf-8")
    (dist / "assets" / "app.js").write_text("export {}", encoding="utf-8")
    app = create_app(replace(settings, frontend_dist=dist), separator=fake)
    with TestClient(app) as c:
        page = c.get("/")
        assert page.status_code == 200 and "Music Universe 3D" in page.text
        script = c.get("/assets/app.js")
        assert script.status_code == 200
        assert script.headers["content-type"].startswith("text/javascript")
        assert c.get("/api/health").json()["status"] == "ok"


def test_pages_allow_the_microphone_only_for_this_site(settings, fake: FakeSeparator, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>Music Universe 3D</title>", encoding="utf-8")
    app = create_app(replace(settings, frontend_dist=dist), separator=fake)
    with TestClient(app) as c:
        for response in (c.get("/"), c.get("/api/health")):
            policy = response.headers["permissions-policy"]
            assert "microphone=(self)" in policy
            assert "camera=()" in policy and "geolocation=()" in policy and "display-capture=()" in policy