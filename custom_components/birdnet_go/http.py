"""Media proxy view and cache (architecture.md §11).

Browsers never contact BirdNET-Go: species images, spectrograms and audio
clips are fetched by Home Assistant and served from

    /api/birdnet_go/{entry_id}/media/{kind}/{ident}

The view can reach exactly three upstream routes, each built by the client
from a validated component. No caller-supplied path, query string or header
other than ``Range`` (audio only) is forwarded upstream.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
import logging
import re
import time
from typing import TYPE_CHECKING, Final, NamedTuple
from urllib.parse import quote, unquote

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.http import KEY_HASS
from homeassistant.util.hass_dict import HassKey

from .api.errors import (
    BirdNetGoAuthError,
    BirdNetGoConnectionError,
    BirdNetGoError,
    BirdNetGoNotFoundError,
    BirdNetGoNotReadyError,
    BirdNetGoRangeError,
    BirdNetGoRateLimitError,
    BirdNetGoTimeoutError,
)
from .api.models import Detection, MediaKind
from .const import (
    DOMAIN,
    MEDIA_CACHE_BYTES,
    MEDIA_CACHE_ITEM_BYTES,
    MEDIA_CONCURRENCY,
    MEDIA_RELAYS,
    MEDIA_WRITE_TIMEOUT,
)

if TYPE_CHECKING:
    from .api.client import MediaResponse
    from .runtime import BirdNetGoConfigEntry

_LOGGER = logging.getLogger(__name__)

MEDIA_URL: Final = "/api/birdnet_go/{entry_id}/media/{kind}/{ident}"
MEDIA_PREFIX: Final = "/api/birdnet_go/"

# Always applied with fullmatch(): ``$`` would also accept a trailing newline.
SPECIES_NAME = re.compile("[A-Za-z][A-Za-z0-9 .'\u00d7-]*")
SPECIES_NAME_MAX = 100
DETECTION_ID = re.compile(r"[1-9][0-9]{0,17}")
_SPACES = re.compile(" {2,}")

# Unsigned media paths, as produced by species_image_path() and media_paths().
MEDIA_PATH = re.compile(
    r"/api/birdnet_go/(?P<entry_id>[A-Za-z0-9_]{1,64})/media/"
    r"(?P<kind>species|spectrogram|audio)/(?P<ident>[^/?#\s]+)"
)

CONTENT_TYPES: Final[dict[MediaKind, frozenset[str]]] = {
    MediaKind.SPECIES_IMAGE: frozenset(
        {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
    ),
    MediaKind.SPECTROGRAM: frozenset({"image/png", "image/jpeg", "image/webp"}),
    MediaKind.AUDIO: frozenset(
        {
            "audio/wav",
            "audio/x-wav",
            "audio/wave",
            "audio/mpeg",
            "audio/mp4",
            "audio/aac",
            "audio/flac",
            "audio/ogg",
            "audio/opus",
            "audio/webm",
        }
    ),
}
CACHE_CONTROL: Final[dict[MediaKind, str]] = {
    MediaKind.SPECIES_IMAGE: "private, max-age=86400",
    MediaKind.SPECTROGRAM: "private, max-age=3600",
    MediaKind.AUDIO: "private, max-age=3600",
}
CACHE_TTL: Final[dict[MediaKind, float]] = {
    MediaKind.SPECIES_IMAGE: 86400.0,
    MediaKind.SPECTROGRAM: 3600.0,
}
SECURITY_HEADERS: Final = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}
DEFAULT_RETRY_AFTER: Final = 5
PASS_THROUGH_HEADERS: Final = ("Content-Range", "Accept-Ranges")
# Describe the encoded body; wrong once aiohttp has decoded it.
ENCODED_LENGTH_HEADERS: Final = frozenset({"Content-Range"})

DATA_MEDIA: HassKey[MediaCache] = HassKey(f"{DOMAIN}_media")


class DetectionMediaPaths(NamedTuple):
    """Proxy paths of a detection's clip; both ``None`` without a clip."""

    spectrogram: str | None
    audio: str | None


# --- paths ---------------------------------------------------------------------


def species_image_path(entry_id: str, scientific_name: str) -> str:
    """Proxy path of a species image."""
    return f"{MEDIA_PREFIX}{entry_id}/media/species/{quote(scientific_name, safe='')}"


def species_image_path_or_none(entry_id: str, scientific_name: str) -> str | None:
    """Proxy path of a species image; ``None`` if the proxy would refuse it."""
    if validate_ident(MediaKind.SPECIES_IMAGE, scientific_name) is None:
        return None
    return species_image_path(entry_id, scientific_name)


def media_paths(entry_id: str, detection: Detection) -> DetectionMediaPaths:
    """Proxy paths of a detection's media."""
    if not detection.has_clip:
        return DetectionMediaPaths(None, None)
    base = f"{MEDIA_PREFIX}{entry_id}/media"
    return DetectionMediaPaths(
        f"{base}/spectrogram/{detection.id}", f"{base}/audio/{detection.id}"
    )


def validate_ident(kind: str, ident: str) -> tuple[MediaKind, str] | None:
    """The media kind and the decoded, validated ident; ``None`` if invalid.

    A species name comes back normalised (runs of spaces collapsed), so every
    spelling the proxy accepts maps to one cache key and one upstream request.
    """
    try:
        media_kind = MediaKind(kind)
    except ValueError:
        return None
    if media_kind is MediaKind.SPECIES_IMAGE:
        if (
            1 <= len(ident) <= SPECIES_NAME_MAX
            and ident == ident.strip()
            and SPECIES_NAME.fullmatch(ident)
        ):
            return media_kind, _SPACES.sub(" ", ident)
        return None
    if DETECTION_ID.fullmatch(ident):
        return media_kind, ident
    return None


class ParsedMediaPath(NamedTuple):
    entry_id: str
    kind: MediaKind
    ident: str


def parse_media_path(path: str) -> ParsedMediaPath | None:
    """Split an unsigned media path; ``None`` unless every part is valid."""
    match = MEDIA_PATH.fullmatch(path)
    if match is None:
        return None
    valid = validate_ident(match["kind"], unquote(match["ident"]))
    if valid is None:
        return None
    return ParsedMediaPath(match["entry_id"], *valid)


def loaded_entry(hass: HomeAssistant, entry_id: str) -> BirdNetGoConfigEntry | None:
    """The loaded BirdNET-Go entry with this id, or ``None``."""
    entry = hass.config_entries.async_get_entry(entry_id)
    if (
        entry is None
        or entry.domain != DOMAIN
        or entry.state is not ConfigEntryState.LOADED
    ):
        return None
    return entry


# --- cache ---------------------------------------------------------------------


@dataclass(slots=True)
class CachedMedia:
    content_type: str
    body: bytes
    expires: float


class RefusedContentType(BirdNetGoError):
    """Upstream sent a content type that is not on the allow-list."""


type CacheKey = tuple[str, str, str]


@dataclass
class MediaCache:
    """Process-wide LRU of image bodies, plus per-entry upstream limits."""

    max_bytes: int = MEDIA_CACHE_BYTES
    max_item_bytes: int = MEDIA_CACHE_ITEM_BYTES
    items: OrderedDict[CacheKey, CachedMedia] = field(default_factory=OrderedDict)
    size: int = 0
    inflight: dict[CacheKey, asyncio.Future[CachedMedia | None]] = field(
        default_factory=dict
    )
    semaphores: dict[str, asyncio.Semaphore] = field(default_factory=dict)
    relays: dict[str, asyncio.Semaphore] = field(default_factory=dict)
    hooked: set[str] = field(default_factory=set)

    def get(self, key: CacheKey) -> CachedMedia | None:
        item = self.items.get(key)
        if item is None:
            return None
        if item.expires <= time.monotonic():
            self._drop(key)
            return None
        self.items.move_to_end(key)
        return item

    def put(self, key: CacheKey, item: CachedMedia) -> None:
        if len(item.body) > min(self.max_item_bytes, self.max_bytes):
            return
        if key in self.items:
            self._drop(key)
        self.items[key] = item
        self.size += len(item.body)
        while self.size > self.max_bytes and self.items:
            self._drop(next(iter(self.items)))

    def _drop(self, key: CacheKey) -> None:
        item = self.items.pop(key, None)
        if item is not None:
            self.size -= len(item.body)

    def drop_entry(self, entry_id: str) -> None:
        for key in [k for k in self.items if k[0] == entry_id]:
            self._drop(key)
        self.semaphores.pop(entry_id, None)
        self.relays.pop(entry_id, None)
        self.hooked.discard(entry_id)

    def _hook(self, entry: BirdNetGoConfigEntry) -> str:
        entry_id = entry.entry_id
        if entry_id not in self.hooked:
            # Dropped again when the entry unloads (§11.4).
            self.hooked.add(entry_id)
            entry.async_on_unload(lambda: self.drop_entry(entry_id))
        return entry_id

    def semaphore(self, entry: BirdNetGoConfigEntry) -> asyncio.Semaphore:
        """At most ``MEDIA_CONCURRENCY`` upstream requests per entry."""
        entry_id = self._hook(entry)
        semaphore = self.semaphores.get(entry_id)
        if semaphore is None:
            semaphore = self.semaphores[entry_id] = asyncio.Semaphore(MEDIA_CONCURRENCY)
        return semaphore

    def relay_slots(self, entry: BirdNetGoConfigEntry) -> asyncio.Semaphore:
        """At most ``MEDIA_RELAYS`` streamed responses relayed at once per entry."""
        entry_id = self._hook(entry)
        slots = self.relays.get(entry_id)
        if slots is None:
            slots = self.relays[entry_id] = asyncio.Semaphore(MEDIA_RELAYS)
        return slots


def media_cache(hass: HomeAssistant) -> MediaCache:
    cache = hass.data.get(DATA_MEDIA)
    if cache is None:
        cache = hass.data[DATA_MEDIA] = MediaCache()
    return cache


# --- the view ------------------------------------------------------------------


def _error(status: int, *, headers: dict[str, str] | None = None) -> web.Response:
    return web.Response(
        status=status,
        headers={**SECURITY_HEADERS, "Cache-Control": "no-store", **(headers or {})},
    )


def _retry_after(err: BirdNetGoNotReadyError | BirdNetGoRateLimitError) -> str:
    seconds = err.retry_after
    if seconds is None:
        return str(DEFAULT_RETRY_AFTER)
    return str(max(1, round(seconds)))


def _upstream_error(err: BirdNetGoError) -> web.Response:
    if isinstance(err, BirdNetGoNotFoundError):
        return _error(404)
    if isinstance(err, BirdNetGoRangeError):
        # The player's mistake, not a broken server: let it see the file's size.
        headers = {"Content-Range": err.content_range} if err.content_range else None
        return _error(416, headers=headers)
    if isinstance(err, BirdNetGoNotReadyError | BirdNetGoRateLimitError):
        return _error(503, headers={"Retry-After": _retry_after(err)})
    if isinstance(err, BirdNetGoTimeoutError):
        return _error(504)
    if isinstance(err, BirdNetGoAuthError):
        _LOGGER.debug("Media request rejected after signing in again: %s", err)
    else:
        _LOGGER.debug("Media request failed: %s", err)
    return _error(502)


def _allowed(kind: MediaKind, content_type: str) -> bool:
    return content_type.lower() in CONTENT_TYPES[kind]


class MediaProxyView(HomeAssistantView):
    """Serves BirdNET-Go media to authenticated Home Assistant users."""

    url = MEDIA_URL
    name = "api:birdnet_go:media"
    requires_auth = True

    async def get(
        self, request: web.Request, entry_id: str, kind: str, ident: str
    ) -> web.StreamResponse:
        hass: HomeAssistant = request.app[KEY_HASS]
        entry = loaded_entry(hass, entry_id)
        if entry is None:
            return _error(404)
        valid = validate_ident(kind, ident)
        if valid is None:
            return _error(400)
        media_kind, name = valid
        cache = media_cache(hass)
        try:
            if media_kind is MediaKind.AUDIO:
                return await self._stream(request, entry, media_kind, name, cache)
            return await self._cached(request, entry, media_kind, name, cache)
        except BirdNetGoError as err:
            return _upstream_error(err)

    async def _cached(
        self,
        request: web.Request,
        entry: BirdNetGoConfigEntry,
        kind: MediaKind,
        ident: str,
        cache: MediaCache,
    ) -> web.StreamResponse:
        """Images: from the cache, or one shared upstream fetch per key."""
        key: CacheKey = (entry.entry_id, kind.value, ident)
        item = cache.get(key)
        if item is None:
            future = cache.inflight.get(key)
            if future is None:
                item = await self._lead(entry, kind, ident, cache, key)
            else:
                item = await asyncio.shield(future)
        if item is None:
            # Too large to cache: stream it without the cache.
            return await self._stream(request, entry, kind, ident, cache)
        return web.Response(
            body=item.body,
            content_type=item.content_type,
            headers={**SECURITY_HEADERS, "Cache-Control": CACHE_CONTROL[kind]},
        )

    async def _lead(
        self,
        entry: BirdNetGoConfigEntry,
        kind: MediaKind,
        ident: str,
        cache: MediaCache,
        key: CacheKey,
    ) -> CachedMedia | None:
        """Fetch for every concurrent request of the same key."""
        future: asyncio.Future[CachedMedia | None] = (
            asyncio.get_running_loop().create_future()
        )
        cache.inflight[key] = future
        try:
            item = await self._fetch(entry, kind, ident, cache)
        except BirdNetGoError as err:
            future.set_exception(err)
            future.exception()  # waiters re-raise it; none may be waiting
            raise
        except BaseException:
            future.set_exception(BirdNetGoConnectionError("media fetch cancelled"))
            future.exception()
            raise
        else:
            future.set_result(item)
            if item is not None:
                cache.put(key, item)
            return item
        finally:
            cache.inflight.pop(key, None)

    async def _fetch(
        self,
        entry: BirdNetGoConfigEntry,
        kind: MediaKind,
        ident: str,
        cache: MediaCache,
    ) -> CachedMedia | None:
        """The whole body, or ``None`` when it is too large to cache."""
        client = entry.runtime_data.client
        async with cache.semaphore(entry), client.media(kind, ident) as response:
            content_type = response.content_type.lower()
            if not _allowed(kind, content_type):
                raise RefusedContentType(f"{kind} media of type {content_type}")
            limit = cache.max_item_bytes
            if response.content_length is not None and response.content_length > limit:
                return None
            chunks: list[bytes] = []
            size = 0
            async for chunk in response.iter_chunks():
                size += len(chunk)
                if size > limit:
                    return None
                chunks.append(chunk)
        return CachedMedia(
            content_type, b"".join(chunks), time.monotonic() + CACHE_TTL[kind]
        )

    async def _stream(
        self,
        request: web.Request,
        entry: BirdNetGoConfigEntry,
        kind: MediaKind,
        ident: str,
        cache: MediaCache,
    ) -> web.StreamResponse:
        """Stream the body through, forwarding ``Range`` for audio."""
        relay_slots = cache.relay_slots(entry)
        if relay_slots.locked():
            # Every relay slot is busy: ask the player to come back rather
            # than queue behind listeners that may be slow.
            return _error(503, headers={"Retry-After": str(DEFAULT_RETRY_AFTER)})
        client = entry.runtime_data.client
        range_header = request.headers.get("Range") if kind is MediaKind.AUDIO else None
        async with relay_slots, AsyncExitStack() as stack:
            # The upstream slot covers the wait for upstream's headers only: a
            # slow listener must not keep others (and every image) waiting.
            async with cache.semaphore(entry):
                upstream = await stack.enter_async_context(
                    client.media(kind, ident, range_header=range_header)
                )
            return await self._relay(request, kind, upstream)

    async def _relay(
        self, request: web.Request, kind: MediaKind, upstream: MediaResponse
    ) -> web.StreamResponse:
        content_type = upstream.content_type.lower()
        if not _allowed(kind, content_type):
            _LOGGER.debug("Refusing %s media of type %s", kind, content_type)
            return _error(502)
        status = 206 if upstream.status == 206 else 200
        headers = {**SECURITY_HEADERS, "Cache-Control": CACHE_CONTROL[kind]}
        # The client asks for identity encoding; if upstream compresses anyway,
        # the chunks are decoded and its lengths and ranges no longer apply.
        encoded = upstream.content_encoding is not None
        headers.update(
            {
                name: upstream.headers[name]
                for name in PASS_THROUGH_HEADERS
                if name in upstream.headers
                and not (encoded and name in ENCODED_LENGTH_HEADERS)
            }
        )
        response = web.StreamResponse(status=status, headers=headers)
        response.content_type = content_type
        if upstream.content_length is not None and not encoded:
            response.content_length = upstream.content_length
        await response.prepare(request)
        try:
            async for chunk in upstream.iter_chunks():
                # A listener that stops reading must not hold the relay open.
                async with asyncio.timeout(MEDIA_WRITE_TIMEOUT):
                    await response.write(chunk)
        except BirdNetGoError as err:
            # Headers are gone; all that is left is to cut the body short.
            _LOGGER.debug("Media stream interrupted: %s", err)
            return response
        except TimeoutError:
            _LOGGER.debug("Media listener stalled for %s s", MEDIA_WRITE_TIMEOUT)
            # Drop the connection: finishing the response would wait on the
            # same stalled listener.
            if request.transport is not None:
                request.transport.abort()
            return response
        await response.write_eof()
        return response


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Register the media proxy view."""
    hass.http.register_view(MediaProxyView())
