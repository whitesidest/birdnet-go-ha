"""Server-sent events: framing, event decoding and reconnecting streams (§5.2)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterable, AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
import json
import logging
import random
from typing import Any, Protocol

from .errors import BirdNetGoAuthError, BirdNetGoError, BirdNetGoParseError
from .models import (
    AudioLevelFrame,
    AudioLevelSample,
    Detection,
    DetectionStreamEvent,
    PendingDetection,
    StreamConnected,
    StreamDetection,
    StreamHeartbeat,
    StreamPending,
)

_LOGGER = logging.getLogger(__name__)

STREAM_READ_TIMEOUT = 90  # seconds without a byte before a stream counts as dropped
STREAM_BACKOFF_MIN = 5.0
STREAM_BACKOFF_MAX = 300.0
STREAM_STABLE_AFTER = 60.0  # a connection this old resets the backoff
STREAM_JITTER = 0.2
MAX_EVENT_BYTES = 1024 * 1024  # an unterminated line or event beyond this is junk

DETECTION_EVENT_TYPES = frozenset({"detection", "new_detection"})

_sleep = asyncio.sleep  # indirection so tests can observe the backoff


@dataclass(frozen=True, slots=True)
class ServerSentEvent:
    """One dispatched event. ``comment`` is set for ``:`` lines, which carry no data."""

    event: str | None
    data: str
    comment: bool = False


class _Content(Protocol):
    def iter_any(self) -> AsyncIterable[bytes]: ...


class _HasContent(Protocol):
    @property
    def content(self) -> _Content: ...


async def parse_sse(
    source: _HasContent | AsyncIterable[bytes],
) -> AsyncIterator[ServerSentEvent]:
    """Yield the events of an SSE body, however its bytes are chunked.

    Accepts an ``aiohttp.ClientResponse`` (its ``content`` is read) or any
    async iterable of byte chunks. Handles multi-line ``data``, comment lines
    and ``\\r\\n`` line endings.
    """
    chunks: AsyncIterable[bytes] = (
        # Not ``content`` itself: that iterates lines, with aiohttp's own limit
        # and a bare ValueError beyond it.
        source if isinstance(source, AsyncIterable) else source.content.iter_any()
    )
    buffer = b""
    event: str | None = None
    data: list[str] = []
    size = 0  # bytes of the event being collected
    async for chunk in chunks:
        buffer += chunk
        *lines, buffer = buffer.split(b"\n")
        for raw in lines:
            line = raw.removesuffix(b"\r").decode("utf-8", errors="replace")
            if not line:
                if data:
                    yield ServerSentEvent(event, "\n".join(data))
                event, data, size = None, [], 0
                continue
            if line.startswith(":"):
                yield ServerSentEvent(None, "", comment=True)
                continue
            name, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if name == "event":
                event = value or None
            elif name == "data":
                data.append(value)
                size += len(raw)
            # `id` and `retry` are not used.
        if size + len(buffer) > MAX_EVENT_BYTES:
            raise BirdNetGoParseError("server-sent event is too large")
    # An event not ended by a blank line is discarded, as the SSE spec says.


def _json(event: ServerSentEvent) -> Any:
    try:
        return json.loads(event.data)
    except ValueError:
        _LOGGER.debug("Ignoring SSE event %r with a body that is not JSON", event.event)
        return None


def decode_detection_event(event: ServerSentEvent) -> DetectionStreamEvent | None:
    """Map one event of ``/detections/stream``; ``None`` for anything unknown."""
    if event.comment or event.event == "heartbeat":
        return StreamHeartbeat()
    if event.event == "connected":
        return StreamConnected()
    payload = _json(event)
    try:
        if event.event == "pending":
            return StreamPending(PendingDetection.from_list(payload))
        if isinstance(payload, dict) and (
            event.event == "detection"
            or payload.get("eventType") in DETECTION_EVENT_TYPES
            or ("id" in payload and "commonName" in payload)
        ):
            return StreamDetection(Detection.from_dict(payload))
    except BirdNetGoParseError as err:
        _LOGGER.debug("Ignoring SSE %r event: %s", event.event, err)
    return None


def decode_audio_level_event(event: ServerSentEvent) -> AudioLevelFrame | None:
    """Map one event of ``/streams/audio-level``; ``None`` for anything else."""
    if event.comment or event.event not in (None, "message", "audio-level"):
        return None
    payload = _json(event)
    if not isinstance(payload, dict) or "levels" not in payload:
        return None
    if payload.get("type", "audio-level") != "audio-level":
        return None
    return AudioLevelSample.from_frame(payload)


type StateCallback = Callable[[bool, Exception | None], None]


class ReconnectingStream[T]:
    """Run one stream forever, reconnecting with exponential backoff.

    ``connect`` opens one connection and returns its items; it ends by raising
    when the connection drops. ``on_state(True, None)`` is called when the
    first item of a connection arrives, ``on_state(False, error)`` after each
    drop or failed attempt. A ``BirdNetGoAuthError`` ends ``run()`` after
    being reported. ``run()`` creates no tasks and stops when cancelled.
    """

    def __init__(
        self,
        connect: Callable[[], AsyncIterator[T]],
        on_item: Callable[[T], None],
        on_state: StateCallback,
        *,
        backoff_min: float = STREAM_BACKOFF_MIN,
        backoff_max: float = STREAM_BACKOFF_MAX,
        stable_after: float = STREAM_STABLE_AFTER,
        name: str = "stream",
    ) -> None:
        self._connect = connect
        self._on_item = on_item
        self._on_state = on_state
        self._backoff_min = backoff_min
        self._backoff_max = backoff_max
        self._stable_after = stable_after
        self._name = name

    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        delay = self._backoff_min
        while True:
            started = loop.time()
            connected = False
            iterator = self._connect()
            try:
                async for item in iterator:
                    if not connected:
                        connected = True
                        self._on_state(True, None)
                    self._on_item(item)
                error: Exception = BirdNetGoError(f"{self._name} ended")
            except BirdNetGoAuthError as err:
                self._on_state(False, err)
                return
            except BirdNetGoError as err:
                error = err
            except Exception as err:
                _LOGGER.exception("Unexpected error in %s", self._name)
                error = err
            finally:
                await _aclose(iterator)
            self._on_state(False, error)
            if connected and loop.time() - started >= self._stable_after:
                delay = self._backoff_min
            wait = delay * (1 + random.uniform(0, STREAM_JITTER))
            _LOGGER.debug(
                "%s dropped (%s); reconnecting in %.1f s", self._name, error, wait
            )
            await _sleep(wait)
            delay = min(delay * 2, self._backoff_max)


async def _aclose(iterator: AsyncIterator[Any]) -> None:
    aclose: Callable[[], Awaitable[None]] | None = getattr(iterator, "aclose", None)
    if aclose is not None:
        await aclose()
