"""Live AI streaming, the binary formats and the local audio bridge."""

from __future__ import annotations

import time
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from tests.conftest import SR, FakeSeparator, make_song, upload
from config import Settings
from live.bridge import LinearResampler, simulated_block
from live.protocol import (
    ProtocolError,
    decode_bridge_block,
    decode_input_block,
    decode_output_chunk,
    encode_bridge_block,
    encode_input_block,
    encode_output_chunk,
)
from live.security import websocket_problem
from live.streaming import StreamingSeparator, StreamPlan, choose_hop
from main import create_app

ORIGIN = {"origin": "http://testserver"}
SHARES = FakeSeparator.LIVE_SHARES


def shares_window(audio: np.ndarray) -> dict[str, np.ndarray]:
    return {n: audio * s for n, s in SHARES.items()}


def same_rate(x: np.ndarray, _a: int, _b: int) -> np.ndarray:
    return x


def plan(hop: float = 1.0, window: float = 2.0, margin: float = 0.5, rate: int = 1000) -> StreamPlan:
    return StreamPlan(rate, rate, window, hop, margin)


def ramp(start: int, frames: int) -> np.ndarray:
    """Each sample holds its own frame number, so positions can be checked exactly."""
    x = np.arange(start, start + frames, dtype=np.float32)
    return np.stack([x, -x])


# -- formats --------------------------------------------------------------------


def test_input_block_round_trip_and_validation() -> None:
    samples = np.random.default_rng(1).normal(size=(2, 300)).astype(np.float32)
    block = decode_input_block(encode_input_block(4800, samples))
    assert block.start_frame == 4800
    np.testing.assert_array_equal(block.samples, samples)

    data = encode_input_block(0, samples)
    with pytest.raises(ProtocolError):
        decode_input_block(data[:-4])
    with pytest.raises(ProtocolError):
        decode_input_block(b"XXXX" + data[4:])
    with pytest.raises(ProtocolError):
        decode_input_block(data[:10])


def test_output_and_bridge_round_trip() -> None:
    groups = np.random.default_rng(2).normal(size=(5, 2, 64)).astype(np.float32)
    seq, start, skipped, decoded = decode_output_chunk(encode_output_chunk(7, 12.5, 1.0, groups))
    assert (seq, start, skipped) == (7, 12.5, 1.0)
    np.testing.assert_array_equal(decoded, groups)

    channels = np.random.default_rng(3).normal(size=(8, 96)).astype(np.float32)
    seq, decoded = decode_bridge_block(encode_bridge_block(3, channels))
    assert seq == 3
    np.testing.assert_array_equal(decoded, channels)


# -- streaming ----------------------------------------------------------------


def test_choose_hop_keeps_up_with_the_measured_speed() -> None:
    assert choose_hop(0.0, 2.0, 0.5) == 1.0
    # 3.0 s per window (this CPU): 1.3 * 3.0 + 0.1 = 4.0 s of new audio per step.
    assert choose_hop(3.0, 7.8, 0.5) == 4.0
    # Too slow: the hop would not fit in the window.
    assert choose_hop(6.0, 7.8, 0.5) is None


def test_chunks_are_contiguous_and_line_up_with_the_input() -> None:
    p = plan()
    stream = StreamingSeparator(shares_window, tuple(SHARES), p, resample=same_rate)
    chunks = []
    for start in range(0, 4000, 250):
        stream.push(start, ramp(start, 250))
        while (job := stream.take_job()) is not None:
            chunks.append(stream.process(job))
    # Jobs end at hop + margin, then every hop: 1.5 s, 2.5 s and 3.5 s.
    assert [c.start_seconds for c in chunks] == [0.0, 1.0, 2.0]
    for c in chunks:
        assert c.groups.shape == (1 + len(SHARES), 2, 1000)
        first = round(c.start_seconds * 1000)
        np.testing.assert_array_equal(c.groups[0], ramp(first, 1000))
        for i, share in enumerate(SHARES.values(), start=1):
            np.testing.assert_allclose(c.groups[i], c.groups[0] * share, rtol=1e-6)
        assert c.skipped_seconds == 0
    assert stream.skipped_frames == 0


def test_falling_behind_skips_to_the_newest_audio_with_a_bounded_buffer() -> None:
    p = plan()
    stream = StreamingSeparator(shares_window, tuple(SHARES), p, resample=same_rate)
    capacity = stream.capacity
    for start in range(0, 60_000, 500):
        stream.push(start, ramp(start, 500))
    assert stream.capacity == capacity == p.window_frames + 2 * p.hop_frames
    job = stream.take_job()
    assert job is not None
    # Newest complete hop: the window ends at 59.5 s, and 58 s of audio were skipped.
    assert job.end_frame == 59_500
    assert job.skipped_frames == 58_000
    chunk = stream.process(job)
    assert chunk.start_seconds == 58.0
    assert chunk.skipped_seconds == 58.0
    np.testing.assert_array_equal(chunk.groups[0], ramp(58_000, 1000))
    assert stream.take_job() is None


def test_gaps_become_silence_and_overlaps_are_trimmed() -> None:
    p = plan()
    stream = StreamingSeparator(shares_window, tuple(SHARES), p, resample=same_rate)
    stream.push(0, ramp(0, 600))
    stream.push(500, ramp(500, 300))  # 100 frames repeated
    stream.push(1000, ramp(1000, 1000))  # 200 frames missing
    assert stream.trimmed_frames == 100
    assert stream.filled_frames == 200
    job = stream.take_job()
    assert job is not None and job.end_frame == 1500
    window = job.window[0]
    # The window covers frames -500..1500: silence before the start, then the ramp with a silent gap.
    np.testing.assert_array_equal(window[500:1300], np.arange(0, 800))
    np.testing.assert_array_equal(window[1300:1500], np.zeros(200))
    np.testing.assert_array_equal(window[1500:], np.arange(1000, 1500))


def test_resampled_chunks_keep_input_timing() -> None:
    p = StreamPlan(48000, 44100, 2.0, 1.0, 0.5)
    stream = StreamingSeparator(shares_window, tuple(SHARES), p)
    t = np.arange(48000 * 2) / 48000
    tone = np.stack([np.sin(2 * np.pi * 440 * t), np.sin(2 * np.pi * 440 * t)]).astype(np.float32)
    stream.push(0, tone)
    job = stream.take_job()
    chunk = stream.process(job)
    assert chunk.start_seconds == 0.0
    assert chunk.groups.shape == (5, 2, 44100)
    # The kept second is the tone (resampled to the model rate), not silence or a shifted copy.
    expected = np.sin(2 * np.pi * 440 * np.arange(44100) / 44100)
    assert np.corrcoef(chunk.groups[0, 0, 2000:-2000], expected[2000:-2000])[0, 1] > 0.99


def test_streaming_resampler_matches_one_pass() -> None:
    t = np.arange(48000) / 48000
    signal = np.stack([np.sin(2 * np.pi * 300 * t), np.cos(2 * np.pi * 300 * t)]).astype(np.float32)
    whole = LinearResampler(2, 48000, 44100).process(signal)
    streamer = LinearResampler(2, 48000, 44100)
    parts = [streamer.process(signal[:, i : i + 960]) for i in range(0, 48000, 960)]
    pieces = np.concatenate(parts, axis=1)
    assert abs(pieces.shape[1] - 44100) <= 1
    n = min(whole.shape[1], pieces.shape[1])
    np.testing.assert_allclose(pieces[:, :n], whole[:, :n], atol=1e-5)


def test_simulated_interface_is_deterministic_and_distinct() -> None:
    a = simulated_block(48000, 4800, 8)
    b = simulated_block(48000, 4800, 8)
    np.testing.assert_array_equal(a, b)
    rms = np.sqrt((a**2).mean(axis=1))
    assert (rms > 0.005).all()
    # Every channel carries a different part, except "Keys left/right", one stereo pair panned left.
    corr = np.abs(np.corrcoef(a))
    assert corr[4, 5] > 0.99
    corr[4, 5] = corr[5, 4] = 0
    assert (corr[np.triu_indices(8, 1)] < 0.95).all()


# -- security -------------------------------------------------------------------


def fake_ws(client: str, origin: str | None, host: str = "127.0.0.1:8000") -> SimpleNamespace:
    headers = {"host": host}
    if origin is not None:
        headers["origin"] = origin
    return SimpleNamespace(client=SimpleNamespace(host=client), headers=headers)


def test_websocket_access_rules() -> None:
    s = Settings()
    assert websocket_problem(fake_ws("127.0.0.1", "http://127.0.0.1:8000"), s) is None
    assert websocket_problem(fake_ws("::1", "http://localhost:5173"), s) is None
    assert websocket_problem(fake_ws("127.0.0.1", None), s) is None
    assert websocket_problem(fake_ws("192.168.1.20", "http://127.0.0.1:8000"), s) is not None
    assert websocket_problem(fake_ws("127.0.0.1", "https://evil.example"), s) is not None


def test_websocket_from_another_site_is_refused(client: TestClient) -> None:
    with pytest.raises(WebSocketDisconnect) as info:
        with client.websocket_connect("/api/live/separate", headers={"origin": "https://evil.example"}) as ws:
            ws.receive_json()
    assert info.value.code == 1008


# -- Live AI socket ---------------------------------------------------------------


def receive_until(ws, kind: str) -> dict:  # type: ignore[no-untyped-def]
    while True:
        message = ws.receive_json()
        if message["type"] == kind:
            return message
        assert message["type"] == "status", message


def test_health_reports_live_ai_and_bridge(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert body["live_ai"] == {"available": True, "model": "umxhq", "model_label": "Open-Unmix HQ", "reason": None}
    assert set(body["bridge"]) == {"available", "reason", "simulated", "asio", "host_apis"}


def test_old_live_model_setting_does_not_silently_use_file_weights(settings: Settings, fake: FakeSeparator) -> None:
    with TestClient(create_app(replace(settings, live_model="htdemucs"), separator=fake)) as c:
        live = c.get("/api/health").json()["live_ai"]
        assert not live["available"]
        assert "umxhq" in live["reason"]


def test_live_download_failure_gives_setup_and_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    torch = pytest.importorskip("torch")
    from separation.base import SeparationUnavailable
    from separation.umxhq import load_window

    def offline(*args, **kwargs):
        raise OSError("Offline")

    monkeypatch.setattr(torch.hub, "load_state_dict_from_url", offline)
    with pytest.raises(SeparationUnavailable, match="Zenodo.*Live Mix or Live Studio"):
        load_window.__wrapped__("cpu")


def test_live_ai_streams_separated_chunks_in_order(client: TestClient, fake: FakeSeparator) -> None:
    song = make_song(4.0)
    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "sampleRate": SR})
        ready = receive_until(ws, "ready")
        assert ready["sources"] == list(SHARES)
        assert ready["hopSeconds"] == 1.0
        assert ready["windowSeconds"] == 2.0
        assert ready["sampleRate"] == SR
        assert ready["delaySeconds"] >= ready["hopSeconds"] + ready["marginSeconds"]
        for start in range(0, song.shape[1], 4410):
            ws.send_bytes(encode_input_block(start, song[:, start : start + 4410]))
        starts = []
        for _ in range(3):
            seq, start, skipped, groups = decode_output_chunk(ws.receive_bytes())
            stats = ws.receive_json()
            assert stats["type"] == "stats" and stats["seq"] == seq
            starts.append(start)
            assert groups.shape == (5, 2, SR)
            first = round(start * SR)
            np.testing.assert_allclose(groups[0], song[:, first : first + SR], atol=1e-6)
            np.testing.assert_allclose(groups[1:].sum(axis=0), groups[0], atol=1e-5)
        assert starts == [0.0, 1.0, 2.0]
        ws.send_json({"type": "stop"})
    assert fake.live_calls == 2 + 3


def test_only_one_live_ai_session_at_a_time(client: TestClient) -> None:
    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as first:
        first.send_json({"type": "start", "sampleRate": SR})
        receive_until(first, "ready")
        with client.websocket_connect("/api/live/separate", headers=ORIGIN) as second:
            error = second.receive_json()
            assert error["type"] == "error"
            assert "already running" in error["message"]
        first.send_json({"type": "stop"})
    # After the first session ends a new one may start.
    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as again:
        again.send_json({"type": "start", "sampleRate": SR})
        assert receive_until(again, "ready")["type"] == "ready"


def test_live_ai_waits_for_an_upload_being_separated(client: TestClient, fake: FakeSeparator, song_wav) -> None:  # type: ignore[no-untyped-def]
    fake.step_seconds = 0.5
    upload(client, song_wav)
    assert fake.started.wait(5)
    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "sampleRate": SR})
        error = ws.receive_json()
    assert error["type"] == "error" and "uploaded song" in error["message"]


def test_live_ai_rejects_bad_input(client: TestClient) -> None:
    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "sampleRate": 12})
        error = ws.receive_json()
    assert error["type"] == "error" and "sample rate" in error["message"]

    with client.websocket_connect("/api/live/separate", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "sampleRate": SR})
        receive_until(ws, "ready")
        ws.send_bytes(b"MU3A" + b"\x00" * 20)
        error = ws.receive_json()
    assert error["type"] == "error"


def test_live_ai_unavailable_without_a_model(settings: Settings, fake: FakeSeparator) -> None:
    fake.available = lambda: False  # type: ignore[method-assign]
    with TestClient(create_app(settings, separator=fake)) as c:
        body = c.get("/api/health").json()
        assert body["live_ai"]["available"] is False
        with c.websocket_connect("/api/live/separate", headers=ORIGIN) as ws:
            ws.send_json({"type": "start", "sampleRate": SR})
            error = ws.receive_json()
    assert error["type"] == "error" and "Live Mix" in error["message"]


# -- bridge -----------------------------------------------------------------------


@pytest.fixture
def bridge_client(settings: Settings, fake: FakeSeparator):  # type: ignore[no-untyped-def]
    app = create_app(replace(settings, bridge_simulated=True), separator=fake)
    with TestClient(app) as c:
        yield c


def test_bridge_lists_the_simulated_interface(bridge_client: TestClient) -> None:
    devices = bridge_client.get("/api/bridge/devices").json()["devices"]
    sim = next(d for d in devices if d["id"] == "simulated")
    assert sim["channels"] == 8
    assert sim["channelNames"][0] == "Vocal mic"
    health = bridge_client.get("/api/health").json()["bridge"]
    assert health["available"] is True and health["simulated"] is True


def test_bridge_streams_every_channel_at_the_browser_rate(bridge_client: TestClient) -> None:
    with bridge_client.websocket_connect("/api/bridge/stream", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "device": "simulated", "channels": 8, "sampleRate": 44100})
        ready = ws.receive_json()
        assert ready["type"] == "ready"
        assert ready["channels"] == 8 and ready["sampleRate"] == 44100 and ready["deviceSampleRate"] == 48000
        t0 = time.perf_counter()
        frames = 0
        seqs = []
        blocks = []
        while frames < 44100 // 2:
            message = ws.receive()
            if message.get("bytes") is None:
                continue
            seq, block = decode_bridge_block(message["bytes"])
            assert block.shape[0] == 8
            seqs.append(seq)
            blocks.append(block)
            frames += block.shape[1]
        elapsed = time.perf_counter() - t0
        ws.send_json({"type": "stop"})
    assert seqs == list(range(1, len(seqs) + 1))
    # Real-time pacing: half a second of audio takes about half a second.
    assert 0.3 < elapsed < 1.5
    audio = np.concatenate(blocks, axis=1)
    rms = np.sqrt((audio**2).mean(axis=1))
    assert (rms > 0.005).all()


def test_bridge_rejects_unknown_devices(bridge_client: TestClient) -> None:
    with bridge_client.websocket_connect("/api/bridge/stream", headers=ORIGIN) as ws:
        ws.send_json({"type": "start", "device": "999", "channels": 2, "sampleRate": 48000})
        error = ws.receive_json()
    assert error["type"] == "error" and "no longer available" in error["message"]


def test_bridge_can_be_switched_off(settings: Settings, fake: FakeSeparator) -> None:
    with TestClient(create_app(replace(settings, bridge_enabled=False), separator=fake)) as c:
        assert c.get("/api/health").json()["bridge"]["available"] is False
        response = c.get("/api/bridge/devices")
        assert response.status_code == 503
        assert "MU3D_BRIDGE" in response.json()["detail"]


# -- real model -----------------------------------------------------------------


@pytest.mark.slow
def test_real_umxhq_streams_faster_than_real_time(settings: Settings) -> None:
    from separation.demucs_separator import DemucsSeparator

    sep = DemucsSeparator(settings)
    if not sep.available():
        pytest.skip("Demucs is not installed")
    live = sep.live_window(settings.live_model)
    window = np.zeros((2, int(live.window_seconds * live.sample_rate)), dtype=np.float32)
    live.separate(window)
    t0 = time.perf_counter()
    live.separate(window)
    forward = time.perf_counter() - t0
    hop = choose_hop(forward, live.window_seconds, 0.5)
    assert hop is not None, f"one pass took {forward:.2f} s"
    p = StreamPlan(SR, live.sample_rate, live.window_seconds, hop, 0.5)
    stream = StreamingSeparator(live.separate, live.sources, p)
    song = make_song(p.window_seconds + hop)
    stream.push(0, song)
    chunk = stream.process(stream.take_job())
    assert chunk.groups.shape[0] == 1 + len(live.sources)
    assert set(live.sources) == {"drums", "bass", "other", "vocals"}
    assert all(np.isfinite(stem).all() and np.max(np.abs(stem)) > 1e-6 for stem in chunk.groups[1:])
    # The model must distinguish low tones from short bursts, not just split the gain.
    spectra = np.abs(np.fft.rfft(chunk.groups[1:, 0]))
    bass, drums = (spectra[live.sources.index(name)] for name in ("bass", "drums"))
    # 55 and 220 Hz have equal amplitude in the input; either can be the loudest.
    low = round(55 * hop)
    assert bass[low] > spectra[:, low].sum() * 0.5
    assert np.mean(drums[round(2000 * hop) :]) > np.mean(bass[round(2000 * hop) :])
    residual = chunk.groups[1:].sum(axis=0) - chunk.groups[0]
    assert np.sqrt((residual**2).mean()) < 1e-5 * np.sqrt((chunk.groups[0] ** 2).mean())
    assert chunk.forward_seconds < hop
    print(f"umxhq window {live.window_seconds:.1f} s, one pass {forward:.2f} s, hop {hop:.2f} s, delay {p.delay_seconds(forward):.2f} s")
