"""Live AI separation and the local audio bridge (WebSockets under /api)."""

from __future__ import annotations

import asyncio
import collections
import json
import logging
import threading
import time
from typing import Any

import numpy as np
from fastapi import APIRouter, HTTPException, Request, WebSocket
from fastapi.concurrency import run_in_threadpool
from starlette.websockets import WebSocketDisconnect, WebSocketState

from config import Settings, log_text
from live.bridge import AudioBridge, BridgeUnavailable, LinearResampler, clamp_channels
from live.protocol import ProtocolError, decode_input_block, encode_bridge_block, encode_output_chunk
from live.security import websocket_problem
from live.streaming import Chunk, SeparationWorker, StreamingSeparator, StreamPlan, choose_hop
from separation.base import LiveWindow, SeparationUnavailable

log = logging.getLogger("mu3d.live")

router = APIRouter(prefix="/api")

#: Results waiting to be sent; when the browser reads too slowly the oldest is dropped.
MAX_PENDING_CHUNKS = 3
#: Bridge audio waiting to be sent, in seconds; older blocks are dropped beyond this.
MAX_PENDING_BRIDGE_SECONDS = 0.5
#: The bridge reports a stopped device when no audio arrives for this long.
BRIDGE_SILENCE_TIMEOUT = 3.0
START_TIMEOUT = 15.0


def _valid_rate(value: Any) -> int:
    try:
        rate = int(value)
    except (TypeError, ValueError):
        rate = 0
    if not 8000 <= rate <= 192000:
        raise ProtocolError("The browser reported an unsupported sample rate.")
    return rate


async def _refuse(ws: WebSocket, message: str) -> None:
    if ws.client_state == WebSocketState.CONNECTED:
        try:
            await ws.send_json({"type": "error", "message": message})
            await ws.close(code=1000)
        except (RuntimeError, WebSocketDisconnect):
            pass


async def _close(ws: WebSocket) -> None:
    if ws.application_state == WebSocketState.CONNECTED and ws.client_state == WebSocketState.CONNECTED:
        try:
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):
            pass


async def _wait_for_stop(ws: WebSocket, on_bytes: Any = None) -> None:
    """Returns when the page sends {"type": "stop"} or disconnects."""
    while True:
        message = await ws.receive()
        if message["type"] == "websocket.disconnect":
            return
        data = message.get("bytes")
        if data is not None:
            if on_bytes is None:
                raise ProtocolError("Unexpected audio data.")
            on_bytes(data)
            continue
        text = message.get("text")
        if text:
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError as exc:
                raise ProtocolError("Unreadable control message.") from exc
            if isinstance(parsed, dict) and parsed.get("type") == "stop":
                return


async def _run_until_first(*coros: Any) -> None:
    tasks = [asyncio.ensure_future(c) for c in coros]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            exc = task.exception()
            if exc is not None:
                raise exc
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


# -- Live AI -------------------------------------------------------------------


def _measure_forward(live: LiveWindow) -> float:
    """Seconds one window takes, measured on the second of two runs (the first warms up)."""
    window = np.zeros((2, int(live.window_seconds * live.sample_rate)), dtype=np.float32)
    live.separate(window)
    t0 = time.perf_counter()
    live.separate(window)
    return time.perf_counter() - t0


@router.websocket("/live/separate")
async def live_separate(ws: WebSocket) -> None:
    settings: Settings = ws.app.state.settings
    problem = websocket_problem(ws, settings)
    if problem:
        await ws.close(code=1008, reason=problem)
        return
    await ws.accept()
    lock: threading.Lock = ws.app.state.live_ai_lock
    if not lock.acquire(blocking=False):
        await _refuse(ws, "Live AI is already running in another window or tab. Stop it there first.")
        return
    worker: SeparationWorker | None = None
    try:
        start = await asyncio.wait_for(ws.receive_json(), START_TIMEOUT)
        rate = _valid_rate(start.get("sampleRate") if isinstance(start, dict) else None)
        separator = ws.app.state.separator
        if not separator.available():
            raise SeparationUnavailable("The AI model is not installed on the server, so Live AI cannot run. Use Live Mix instead.")
        if any(job.status in ("queued", "processing") for job in ws.app.state.jobs.list()):
            raise SeparationUnavailable(
                "The AI service is separating an uploaded song. Start Live AI when it has finished."
            )
        await ws.send_json({"type": "status", "message": "Loading the AI model"})
        live: LiveWindow = await run_in_threadpool(separator.live_window, settings.live_model)
        await ws.send_json({"type": "status", "message": "Measuring how fast this computer separates"})
        forward = await run_in_threadpool(_measure_forward, live)
        hop = settings.live_hop_seconds or choose_hop(forward, live.window_seconds, settings.live_margin_seconds)
        if hop is None:
            raise SeparationUnavailable(
                f"This computer needs {forward:.1f} s to separate {live.window_seconds:.1f} s of audio, which is too "
                "slow for Live AI. Use Live Mix, or start the service on a computer with a supported GPU."
            )
        plan = StreamPlan(rate, live.sample_rate, live.window_seconds, hop, settings.live_margin_seconds)
        stream = StreamingSeparator(live.separate, live.sources, plan)
        loop = asyncio.get_running_loop()
        outbox: asyncio.Queue[Chunk | BaseException] = asyncio.Queue()
        dropped = 0

        def offer(item: Chunk | BaseException) -> None:
            nonlocal dropped
            if isinstance(item, Chunk) and outbox.qsize() >= MAX_PENDING_CHUNKS:
                try:
                    outbox.get_nowait()
                    dropped += 1
                except asyncio.QueueEmpty:
                    pass
            outbox.put_nowait(item)

        worker = SeparationWorker(
            stream,
            deliver=lambda chunk: loop.call_soon_threadsafe(offer, chunk),
            on_error=lambda exc: loop.call_soon_threadsafe(offer, exc),
        )
        delay = plan.delay_seconds(forward)
        await ws.send_json(
            {
                "type": "ready",
                "model": settings.live_model,
                "modelLabel": live.label,
                "sources": list(live.sources),
                "sampleRate": live.sample_rate,
                "windowSeconds": live.window_seconds,
                "hopSeconds": hop,
                "marginSeconds": settings.live_margin_seconds,
                "forwardSeconds": round(forward, 3),
                "delaySeconds": round(delay, 3),
                "device": separator.device(),
                "deviceName": separator.device_name(),
            }
        )
        log.info("Live AI started: %s Hz input, hop %.2f s, window %.1f s, one pass %.2f s", rate, hop, live.window_seconds, forward)
        worker.start()

        def on_bytes(data: bytes) -> None:
            block = decode_input_block(data)
            stream.push(block.start_frame, block.samples)
            worker.notify()

        async def send() -> None:
            while True:
                item = await outbox.get()
                if isinstance(item, BaseException):
                    raise item
                await ws.send_bytes(encode_output_chunk(item.seq, item.start_seconds, item.skipped_seconds, item.groups))
                await ws.send_json(
                    {
                        "type": "stats",
                        "seq": item.seq,
                        "forwardSeconds": round(item.forward_seconds, 3),
                        "skippedSeconds": round(stream.skipped_frames / rate, 3),
                        "filledSeconds": round(stream.filled_frames / rate, 3),
                        "droppedChunks": dropped,
                    }
                )

        await _run_until_first(_wait_for_stop(ws, on_bytes), send())
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    except asyncio.TimeoutError:
        await _refuse(ws, "The page did not start Live AI in time.")
    except (ProtocolError, SeparationUnavailable) as exc:
        await _refuse(ws, str(exc))
    except Exception as exc:
        log.exception("Live AI failed")
        await _refuse(ws, f"Live AI stopped because of an error: {log_text(exc)[:200]}")
    finally:
        if worker is not None:
            await run_in_threadpool(worker.stop)
        lock.release()
        await _close(ws)
        log.info("Live AI stopped")


# -- Audio bridge ----------------------------------------------------------------


def _bridge(request_or_ws: Request | WebSocket) -> AudioBridge:
    return request_or_ws.app.state.bridge


@router.get("/bridge/devices")
def bridge_devices(request: Request) -> dict[str, Any]:
    try:
        devices = _bridge(request).devices()
    except BridgeUnavailable as exc:
        raise HTTPException(503, str(exc)) from exc
    return {"devices": [d.to_json() for d in devices]}


@router.websocket("/bridge/stream")
async def bridge_stream(ws: WebSocket) -> None:
    settings: Settings = ws.app.state.settings
    problem = websocket_problem(ws, settings)
    if problem:
        await ws.close(code=1008, reason=problem)
        return
    await ws.accept()
    lock: threading.Lock = ws.app.state.bridge_lock
    if not lock.acquire(blocking=False):
        await _refuse(ws, "The audio bridge is already streaming to another window or tab. Stop it there first.")
        return
    bridge = _bridge(ws)
    handle: Any = None
    try:
        start = await asyncio.wait_for(ws.receive_json(), START_TIMEOUT)
        if not isinstance(start, dict):
            raise ProtocolError("Unreadable start message.")
        out_rate = _valid_rate(start.get("sampleRate"))
        device = await run_in_threadpool(bridge.find, str(start.get("device", "")))
        channels = clamp_channels(start.get("channels"), device.channels)
        loop = asyncio.get_running_loop()
        pending: collections.deque[np.ndarray] = collections.deque()
        wake = asyncio.Event()
        stats = {"pendingFrames": 0, "droppedSeconds": 0.0, "overflows": 0}
        max_frames = int(MAX_PENDING_BRIDGE_SECONDS * device.sample_rate)

        def offer(block: np.ndarray) -> None:
            pending.append(block)
            stats["pendingFrames"] += block.shape[1]
            while stats["pendingFrames"] > max_frames and len(pending) > 1:
                old = pending.popleft()
                stats["pendingFrames"] -= old.shape[1]
                stats["droppedSeconds"] += old.shape[1] / device.sample_rate
            wake.set()

        def on_status(_text: str) -> None:
            stats["overflows"] += 1

        handle = await run_in_threadpool(
            bridge.open,
            device,
            channels,
            lambda block: loop.call_soon_threadsafe(offer, block),
            lambda text: loop.call_soon_threadsafe(on_status, text),
        )
        resampler = LinearResampler(channels, device.sample_rate, out_rate)
        await ws.send_json(
            {
                "type": "ready",
                "device": device.to_json(),
                "channels": channels,
                "sampleRate": out_rate,
                "deviceSampleRate": device.sample_rate,
            }
        )
        log.info("Bridge started: %s, %d channels, %s Hz -> %s Hz", log_text(device.name), channels, device.sample_rate, out_rate)

        async def send() -> None:
            seq = 0
            last_stats = time.monotonic()
            while True:
                try:
                    await asyncio.wait_for(wake.wait(), BRIDGE_SILENCE_TIMEOUT)
                except asyncio.TimeoutError as exc:
                    raise BridgeUnavailable(
                        f'"{device.name}" stopped sending audio. It may have been unplugged or switched off.'
                    ) from exc
                wake.clear()
                while pending:
                    block = pending.popleft()
                    stats["pendingFrames"] -= block.shape[1]
                    out = resampler.process(block)
                    if out.shape[1] == 0:
                        continue
                    seq += 1
                    await ws.send_bytes(encode_bridge_block(seq, out))
                now = time.monotonic()
                if now - last_stats >= 1.0:
                    last_stats = now
                    await ws.send_json(
                        {"type": "stats", "droppedSeconds": round(stats["droppedSeconds"], 3), "overflows": stats["overflows"]}
                    )

        await _run_until_first(_wait_for_stop(ws), send())
    except (WebSocketDisconnect, asyncio.CancelledError):
        pass
    except asyncio.TimeoutError:
        await _refuse(ws, "The page did not start the audio bridge in time.")
    except (ProtocolError, BridgeUnavailable) as exc:
        await _refuse(ws, str(exc))
    except Exception as exc:
        log.exception("Audio bridge failed")
        await _refuse(ws, f"The audio bridge stopped because of an error: {log_text(exc)[:200]}")
    finally:
        if handle is not None:
            await run_in_threadpool(handle.close)
        lock.release()
        await _close(ws)
        log.info("Bridge stopped")
