"""SSE framing, event decoding and the reconnecting stream, without a server."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path
from typing import Any

import pytest

from custom_components.birdnet_go.api import (
    BirdNetGoAuthError,
    BirdNetGoConnectionError,
    BirdNetGoParseError,
    ReconnectingStream,
    ServerSentEvent,
    StreamConnected,
    StreamDetection,
    StreamHeartbeat,
    StreamPending,
    parse_sse,
    sse,
)
from custom_components.birdnet_go.api.sse import (
    decode_audio_level_event,
    decode_detection_event,
)

CAPTURE = Path(__file__).parent.parent / "fixtures" / "v2" / "guest"


async def _chunks(*parts: bytes) -> AsyncIterator[bytes]:
    for part in parts:
        yield part


async def _collect(source: Any) -> list[ServerSentEvent]:
    return [event async for event in parse_sse(source)]


async def test_parse_sse_frames() -> None:
    body = (
        b": hello\r\n"
        b"event: connected\r\n"
        b'data: {"a": 1}\r\n'
        b"\r\n"
        b"data: line one\n"
        b"data: line two\n"
        b"id: 7\n"
        b"retry: 1000\n"
        b"\n"
        b"event: nothing\n"
        b"\n"
        b"data:no-space\n"
        b"\n"
        b"data: trailing"
    )
    expected = [
        ServerSentEvent(None, "", comment=True),
        ServerSentEvent("connected", '{"a": 1}'),
        ServerSentEvent(None, "line one\nline two"),
        ServerSentEvent(None, "no-space"),
        # "trailing" never ends with a blank line, so it is discarded.
    ]
    assert await _collect(_chunks(body)) == expected
    # Byte-at-a-time delivery, splitting \r\n and multi-byte characters, is the same.
    assert (
        await _collect(_chunks(*(body[i : i + 1] for i in range(len(body)))))
        == expected
    )
    snowman = "data: \u2603\n\n".encode()
    pieces = _chunks(*(snowman[i : i + 1] for i in range(len(snowman))))
    assert await _collect(pieces) == [ServerSentEvent(None, "\u2603")]


async def test_parse_sse_reads_response_content() -> None:
    class Content:
        def iter_any(self) -> AsyncIterator[bytes]:
            return _chunks(b"event: heartbeat\ndata: {}\n\n")

    class Response:
        content = Content()

    assert await _collect(Response()) == [ServerSentEvent("heartbeat", "{}")]


def _event(name: str | None, data: Any) -> ServerSentEvent:
    return ServerSentEvent(name, json.dumps(data))


def _captured(name: str) -> Any:
    """The data of the first captured event called ``name``."""
    events = json.loads((CAPTURE / "sse_detections.json").read_text())
    return next(event["data"] for event in events if event["event"] == name)


def test_decode_detection_events() -> None:
    detection = _captured("detection")
    pending = _captured("pending")

    assert decode_detection_event(_event("connected", {})) == StreamConnected()
    assert decode_detection_event(_event("heartbeat", {})) == StreamHeartbeat()
    assert decode_detection_event(ServerSentEvent(None, "", True)) == StreamHeartbeat()

    named = decode_detection_event(_event("detection", detection))
    assert isinstance(named, StreamDetection)
    assert named.detection.id == detection["id"]
    # Recognised by eventType, or by id + commonName, without an event name.
    assert decode_detection_event(_event(None, detection)) == named
    plain = {k: v for k, v in detection.items() if k != "eventType"}
    assert decode_detection_event(_event("message", plain)) == named

    items = decode_detection_event(_event("pending", pending))
    assert isinstance(items, StreamPending)
    assert items.items[0].source_id == "rtsp_24de803e"
    assert decode_detection_event(_event("pending", [])) == StreamPending(())


def test_decode_detection_ignores_unknown_and_broken() -> None:
    assert decode_detection_event(_event("brand_new", {"x": 1})) is None
    assert decode_detection_event(ServerSentEvent("detection", "{not json")) is None
    assert decode_detection_event(_event("detection", {"id": 1})) is None
    assert decode_detection_event(_event("pending", {"oops": 1})) is None


def test_decode_audio_level_events() -> None:
    frame = decode_audio_level_event(
        _event(None, {"type": "audio-level", "levels": {"x": {"level": 5}}})
    )
    assert frame is not None
    assert frame[0].registry_id == "x"
    assert frame[0].level == 5
    assert decode_audio_level_event(ServerSentEvent(None, "", True)) is None
    assert decode_audio_level_event(_event("heartbeat", {"levels": {}})) is None
    assert (
        decode_audio_level_event(_event(None, {"type": "other", "levels": {}})) is None
    )
    assert decode_audio_level_event(_event(None, {"type": "audio-level"})) is None
    assert decode_audio_level_event(ServerSentEvent(None, "nope")) is None


# --- ReconnectingStream ------------------------------------------------------------


class Script:
    """A fake ``connect``: each call plays the next scripted connection."""

    def __init__(self, *connections: tuple[list[int], BaseException | None]) -> None:
        self.connections = list(connections)
        self.calls = 0
        self.closed = 0

    def __call__(self) -> AsyncIterator[int]:
        return self._run()

    async def _run(self) -> AsyncIterator[int]:
        self.calls += 1
        try:
            if not self.connections:
                await asyncio.Event().wait()  # hang until cancelled
            items, error = self.connections.pop(0)
            for item in items:
                yield item
            if error is not None:
                raise error
        finally:
            self.closed += 1


@pytest.fixture
def sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    recorded: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded.append(delay)
        await asyncio.sleep(0)

    monkeypatch.setattr(sse, "_sleep", fake_sleep)
    monkeypatch.setattr(sse.random, "uniform", lambda low, high: high)
    return recorded


async def test_reconnects_with_exponential_backoff(sleeps: list[float]) -> None:
    drop = BirdNetGoConnectionError("dropped")
    script = Script(
        ([], drop), ([], drop), ([], drop), ([], drop), ([1], drop), ([2], None)
    )
    items: list[int] = []
    states: list[tuple[bool, Exception | None]] = []
    stream = ReconnectingStream(
        script,
        items.append,
        lambda up, err: states.append((up, err)),
        backoff_min=1,
        backoff_max=5,
        stable_after=3600,
    )
    task = asyncio.create_task(stream.run())
    async with asyncio.timeout(2):
        while script.calls < 7:  # noqa: ASYNC110
            await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert items == [1, 2]
    # 20% jitter on top of 1, 2, 4, 5 (capped), 5, then 5 again after a clean end.
    assert sleeps == pytest.approx([1.2, 2.4, 4.8, 6.0, 6.0, 6.0])
    assert [up for up, _ in states] == [False] * 4 + [True, False, True, False]
    assert states[0][1] is drop
    # Every connection was closed, including the one cancelled mid-wait.
    assert script.closed == script.calls == 7


async def test_backoff_resets_after_a_stable_connection(
    sleeps: list[float], monkeypatch: pytest.MonkeyPatch
) -> None:
    drop = BirdNetGoConnectionError("dropped")
    script = Script(([], drop), ([], drop), ([1], drop), ([], drop))
    stream = ReconnectingStream(
        script, lambda item: None, lambda up, err: None, backoff_min=1, stable_after=0
    )
    task = asyncio.create_task(stream.run())
    async with asyncio.timeout(2):
        while script.calls < 5:  # noqa: ASYNC110
            await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert sleeps == pytest.approx([1.2, 2.4, 1.2, 2.4])


async def test_auth_error_ends_the_loop(sleeps: list[float]) -> None:
    denied = BirdNetGoAuthError("no")
    script = Script(([1], BirdNetGoConnectionError("x")), ([], denied))
    states: list[tuple[bool, Exception | None]] = []
    stream = ReconnectingStream(
        script, lambda item: None, lambda up, err: states.append((up, err))
    )
    async with asyncio.timeout(2):
        await stream.run()
    assert states[-1] == (False, denied)
    assert script.calls == 2


async def test_unexpected_errors_do_not_end_the_loop(
    sleeps: list[float], caplog: pytest.LogCaptureFixture
) -> None:
    script = Script(([1, 2], None), ([3], BirdNetGoAuthError("stop")))
    seen: list[int] = []

    def on_item(item: int) -> None:
        seen.append(item)
        if item == 1:
            raise RuntimeError("bug in a callback")

    stream = ReconnectingStream(script, on_item, lambda up, err: None, name="test")
    async with asyncio.timeout(2):
        await stream.run()
    assert seen == [1, 3]
    assert "Unexpected error in test" in caplog.text


async def test_cancel_leaves_no_task(sleeps: list[float]) -> None:
    script = Script()  # hangs on the first connection
    stream = ReconnectingStream(script, lambda item: None, lambda up, err: None)
    before = asyncio.all_tasks()
    task = asyncio.create_task(stream.run())
    async with asyncio.timeout(2):
        while script.calls < 1:  # noqa: ASYNC110
            await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert script.closed == 1
    assert asyncio.all_tasks() == before


@pytest.mark.parametrize(
    "chunk", [b"x" * 65536, b"data: " + b"x" * 1000 + b"\n"], ids=["line", "event"]
)
async def test_parse_sse_refuses_an_endless_event(chunk: bytes) -> None:
    async def endless() -> AsyncIterator[bytes]:
        while True:
            yield chunk

    with pytest.raises(BirdNetGoParseError):
        await _collect(endless())
