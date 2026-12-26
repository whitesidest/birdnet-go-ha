"""The media proxy (architecture.md §11)."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from unittest.mock import patch

import aiohttp
from aiohttp import web
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.api import Detection, MediaKind
from custom_components.birdnet_go.const import (
    DOMAIN,
    MEDIA_CONCURRENCY,
    MEDIA_RELAYS,
)
from custom_components.birdnet_go.http import (
    CONTENT_TYPES,
    DATA_MEDIA,
    media_paths,
    parse_media_path,
    species_image_path,
    species_image_path_or_none,
    validate_ident,
)
from tests.mock_server import media
from tests.mock_server.server import MockBirdNet

CROW = "Corvus brachyrhynchos"


def _media_requests(mock: MockBirdNet, fragment: str) -> list[dict]:
    return [r for r in mock.requests if fragment in r["path"]]


def _detection_id(mock: MockBirdNet) -> int:
    return mock.state.detections[-1].id


def _path(entry: MockConfigEntry, kind: str, ident: str | int) -> str:
    if kind == "species":
        return species_image_path(entry.entry_id, str(ident))
    return f"/api/birdnet_go/{entry.entry_id}/media/{kind}/{ident}"


# --- paths -------------------------------------------------------------------------


def test_path_builders() -> None:
    assert (
        species_image_path("abc", "Corvus brachyrhynchos")
        == "/api/birdnet_go/abc/media/species/Corvus%20brachyrhynchos"
    )
    with_clip = Detection(
        id=7,
        detected_at=None,  # type: ignore[arg-type]
        scientific_name=CROW,
        common_name="American Crow",
        has_clip=True,
    )
    paths = media_paths("abc", with_clip)
    assert paths.spectrogram == "/api/birdnet_go/abc/media/spectrogram/7"
    assert paths.audio == "/api/birdnet_go/abc/media/audio/7"
    without = Detection(
        id=7,
        detected_at=None,  # type: ignore[arg-type]
        scientific_name=CROW,
        common_name="American Crow",
    )
    assert media_paths("abc", without) == (None, None)


@pytest.mark.parametrize(
    ("path", "valid"),
    [
        ("/api/birdnet_go/e1/media/species/Corvus%20brachyrhynchos", True),
        ("/api/birdnet_go/e1/media/species/Hybrid%20%C3%97%20bird", True),
        ("/api/birdnet_go/e1/media/species/O%27Brien", True),
        ("/api/birdnet_go/e1/media/species/%2E%2E%2F%2E%2E", False),
        ("/api/birdnet_go/e1/media/species/a%2Fb", False),
        ("/api/birdnet_go/e1/media/species/" + "a" * 101, False),
        ("/api/birdnet_go/e1/media/species/1abc", False),
        ("/api/birdnet_go/e1/media/spectrogram/123", True),
        ("/api/birdnet_go/e1/media/spectrogram/0123", False),
        ("/api/birdnet_go/e1/media/audio/1234567890123456789", False),
        ("/api/birdnet_go/e1/media/audio/-1", False),
        ("/api/birdnet_go/e1/media/video/1", False),
        ("/api/birdnet_go/e1/media/audio/1/extra", False),
        ("/api/birdnet_go/../media/audio/1", False),
        # A trailing newline must not slip past "$" (security review L6).
        ("/api/birdnet_go/e1/media/audio/123%0A", False),
        ("/api/birdnet_go/e1/media/audio/123\n", False),
        ("/api/birdnet_go/e1/media/species/Turdus%20merula%0A", False),
        ("/api/birdnet_go/e1/media/species/Turdus%20merula%20", False),
        ("/api/birdnet_go/e1/media/species/%20Turdus%20merula", False),
        ("/api/birdnet_go/e1\n/media/audio/1", False),
    ],
)
def test_parse_media_path(path: str, valid: bool) -> None:
    assert (parse_media_path(path) is not None) is valid


# --- authentication and authorization ---------------------------------------------


async def test_unsigned_request_is_rejected(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client_no_auth,
) -> None:
    client = await hass_client_no_auth()
    response = await client.get(_path(init_integration, "species", CROW))
    assert response.status == 401
    assert not _media_requests(mock_birdnet, "/media/image/")


async def test_bad_signature_is_rejected(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client_no_auth,
) -> None:
    client = await hass_client_no_auth()
    path = _path(init_integration, "spectrogram", _detection_id(mock_birdnet))
    response = await client.get(f"{path}?authSig=not-a-signature")
    assert response.status == 401

    # A signature for one path does not open another.
    other = _path(init_integration, "species", CROW)
    signed = async_sign_path(hass, other, timedelta(minutes=5))
    response = await client.get(f"{path}?{signed.partition('?')[2]}")
    assert response.status == 401


async def test_signed_request_is_served(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client_no_auth,
    hass_ws_client,
) -> None:
    ws = await hass_ws_client(hass)
    path = _path(init_integration, "species", CROW)
    await ws.send_json_auto_id({"type": "birdnet_go/media/sign", "paths": [path]})
    url = (await ws.receive_json())["result"]["urls"][path]

    client = await hass_client_no_auth()
    response = await client.get(url)
    assert response.status == 200
    assert response.headers["Content-Type"] == "image/png"
    assert response.headers["Cache-Control"] == "private, max-age=86400"
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["Content-Security-Policy"] == "default-src 'none'; sandbox"
    assert await response.read() == media.png(CROW)


async def test_unknown_entry_is_404(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_client,
) -> None:
    client = await hass_client()
    response = await client.get("/api/birdnet_go/nope/media/spectrogram/1")
    assert response.status == 404

    # An entry of another integration, or one that is not loaded, is unknown too.
    other = MockConfigEntry(domain="other_domain", data={})
    other.add_to_hass(hass)
    response = await client.get(f"/api/birdnet_go/{other.entry_id}/media/audio/1")
    assert response.status == 404
    unloaded = MockConfigEntry(domain=DOMAIN, data={}, version=2)
    unloaded.add_to_hass(hass)
    response = await client.get(f"/api/birdnet_go/{unloaded.entry_id}/media/audio/1")
    assert response.status == 404


@pytest.mark.parametrize(
    "suffix",
    [
        "species/..%2F..%2F..%2Fapi%2Fv2%2Fsettings",
        "species/..%2Fconfig",
        "species/%2e%2e",
        "species/Corvus%2Fbrachyrhynchos",
        "spectrogram/..%2F1",
        "spectrogram/1%3Fid%3D2",
        "audio/abc",
        "audio/0",
        "other/1",
    ],
)
async def test_path_traversal_and_bad_idents_are_rejected(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
    suffix: str,
) -> None:
    client = await hass_client()
    before = len(mock_birdnet.requests)
    response = await client.get(
        f"/api/birdnet_go/{init_integration.entry_id}/media/{suffix}"
    )
    assert response.status in (400, 404)
    assert len(mock_birdnet.requests) == before


async def test_raw_traversal_never_reaches_the_view(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    before = len(mock_birdnet.requests)
    response = await client.get(
        f"/api/birdnet_go/{init_integration.entry_id}/media/species/../../settings"
    )
    assert response.status in (400, 401, 404)
    assert len(mock_birdnet.requests) == before


async def test_only_get(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    client = await hass_client()
    response = await client.post(_path(init_integration, "species", CROW))
    assert response.status == 405


# --- upstream mapping ----------------------------------------------------------------


async def test_upstream_routes_and_no_forwarding(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    ident = _detection_id(mock_birdnet)
    response = await client.get(
        _path(init_integration, "spectrogram", ident) + "?evil=1",
        headers={"X-Custom": "203.0.113.9", "Cookie": "a=b"},
    )
    assert response.status == 200
    assert response.headers["Cache-Control"] == "private, max-age=3600"
    upstream = _media_requests(mock_birdnet, "/spectrogram/")[-1]
    assert upstream["path"] == f"/api/v2/spectrogram/{ident}"
    assert upstream["query"] == {}
    assert "X-Custom" not in upstream["headers"]
    assert "a=b" not in upstream["headers"].get("Cookie", "")


async def test_upstream_404(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    client = await hass_client()
    response = await client.get(_path(init_integration, "spectrogram", 999999999))
    assert response.status == 404
    response = await client.get(_path(init_integration, "species", "Nonexistus avis"))
    assert response.status == 404


async def test_upstream_503_passes_retry_after(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    ident = _detection_id(mock_birdnet)
    mock_birdnet.media_not_ready("audio", ident, retry_after=12)
    response = await client.get(_path(init_integration, "audio", ident))
    assert response.status == 503
    assert response.headers["Retry-After"] == "12"
    assert response.headers["Cache-Control"] == "no-store"

    mock_birdnet.media_not_ready("spectrogram", ident, retry_after=None)
    response = await client.get(_path(init_integration, "spectrogram", ident))
    assert response.status == 503
    assert response.headers["Retry-After"] == "5"

    # A 503 is not cached: once the clip is ready it is served.
    mock_birdnet.media_ready("spectrogram", ident)
    response = await client.get(_path(init_integration, "spectrogram", ident))
    assert response.status == 200


async def test_upstream_unreachable(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    ident = _detection_id(mock_birdnet)
    await mock_birdnet.stop()
    response = await client.get(_path(init_integration, "audio", ident))
    assert response.status == 502


async def test_disallowed_content_type_is_502(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    restricted = {**CONTENT_TYPES, MediaKind.SPECIES_IMAGE: frozenset({"image/jpeg"})}
    with patch("custom_components.birdnet_go.http.CONTENT_TYPES", restricted):
        response = await client.get(_path(init_integration, "species", CROW))
        assert response.status == 502
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        response = await client.get(
            _path(init_integration, "audio", _detection_id(mock_birdnet))
        )
        assert response.status == 200
    # Nothing was cached from the refused response.
    response = await client.get(_path(init_integration, "species", CROW))
    assert response.status == 200


# --- audio and Range -----------------------------------------------------------------


async def test_audio_range_pass_through(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    ident = _detection_id(mock_birdnet)
    path = _path(init_integration, "audio", ident)
    whole = media.wav()

    response = await client.get(path)
    assert response.status == 200
    assert response.headers["Content-Type"] == "audio/wav"
    assert response.headers["Accept-Ranges"] == "bytes"
    assert int(response.headers["Content-Length"]) == len(whole)
    assert await response.read() == whole

    response = await client.get(path, headers={"Range": "bytes=100-199"})
    assert response.status == 206
    assert response.headers["Content-Range"] == f"bytes 100-199/{len(whole)}"
    assert await response.read() == whole[100:200]
    assert _media_requests(mock_birdnet, "/media/audio")[-1]["headers"]["Range"] == (
        "bytes=100-199"
    )


async def test_range_is_not_forwarded_for_images(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    response = await client.get(
        _path(init_integration, "species", CROW), headers={"Range": "bytes=0-1"}
    )
    assert response.status == 200
    upstream = _media_requests(mock_birdnet, "/media/image/")[-1]
    assert "Range" not in upstream["headers"]


# --- cache -----------------------------------------------------------------------------


async def test_images_are_cached_and_shared(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    path = _path(init_integration, "species", CROW)
    responses = await asyncio.gather(*(client.get(path) for _ in range(5)))
    assert all(r.status == 200 for r in responses)
    assert len(_media_requests(mock_birdnet, "/media/image/")) == 1
    response = await client.get(path)
    assert response.status == 200
    assert len(_media_requests(mock_birdnet, "/media/image/")) == 1

    # Audio is never cached.
    ident = _detection_id(mock_birdnet)
    for _ in range(2):
        await client.get(_path(init_integration, "audio", ident))
    assert len(_media_requests(mock_birdnet, "/media/audio")) == 2


async def test_cache_is_bounded_and_dropped_on_unload(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    await client.get(_path(init_integration, "species", CROW))
    cache = hass.data[DATA_MEDIA]
    one = cache.size
    assert one > 0

    cache.max_bytes = one + one // 2
    ident = _detection_id(mock_birdnet)
    other = next(sci for sci, _ in mock_birdnet.state.species.values() if sci != CROW)
    assert (await client.get(_path(init_integration, "species", other))).status == 200
    await client.get(_path(init_integration, "spectrogram", ident))
    assert cache.size <= cache.max_bytes
    assert len(cache.items) <= 1
    assert (init_integration.entry_id, "species", CROW) not in cache.items

    # Bodies larger than the per-item limit are streamed, not cached.
    cache.items.clear()
    cache.size = 0
    cache.max_item_bytes = 10
    response = await client.get(_path(init_integration, "species", CROW))
    assert response.status == 200
    assert await response.read() == media.png(CROW)
    assert not cache.items

    cache.max_item_bytes = 4 * 1024 * 1024
    await client.get(_path(init_integration, "species", CROW))
    assert cache.items
    assert await hass.config_entries.async_unload(init_integration.entry_id)
    assert not cache.items


# --- slow listeners and bad ranges ---------------------------------------------------


async def test_slow_audio_listeners_do_not_starve_other_media(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    release = asyncio.Event()
    real = init_integration.runtime_data.client.media

    class Stalled:
        status = 200
        content_type = "audio/wav"
        content_length = None
        content_encoding = None
        headers: dict[str, str] = {}  # noqa: RUF012

        async def iter_chunks(self):
            yield b"RIFF"
            await release.wait()

    @asynccontextmanager
    async def media_of(kind, ident, **kwargs):
        if kind is MediaKind.AUDIO:
            yield Stalled()
        else:
            async with real(kind, ident, **kwargs) as response:
                yield response

    client = await hass_client()
    with patch.object(init_integration.runtime_data.client, "media", media_of):
        listeners = [
            await client.get(_path(init_integration, "audio", 1))
            for _ in range(MEDIA_CONCURRENCY + 1)
        ]
        async with asyncio.timeout(5):
            image = await client.get(_path(init_integration, "species", CROW))
        assert image.status == 200
        release.set()
        for listener in listeners:
            assert await listener.read() == b"RIFF"


async def test_unsatisfiable_range_is_passed_through(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    path = _path(init_integration, "audio", _detection_id(mock_birdnet))
    response = await client.get(path, headers={"Range": "bytes=99999999-"})
    assert response.status == 416
    assert response.headers["Content-Range"] == f"bytes */{len(media.wav())}"


# --- security review (D4) ------------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "ident", "expected"),
    [
        ("audio", "123", "123"),
        ("audio", "123\n", None),
        ("species", "Turdus merula", "Turdus merula"),
        ("species", "Turdus  merula", "Turdus merula"),
        ("species", "Turdus merula\n", None),
        ("species", "Turdus merula ", None),
        ("species", " Turdus merula", None),
    ],
)
def test_validate_ident_is_anchored_and_normalised(
    kind: str, ident: str, expected: str | None
) -> None:
    valid = validate_ident(kind, ident)
    assert (valid[1] if valid else None) == expected


def test_species_image_path_or_none() -> None:
    assert species_image_path_or_none("e1", CROW) == species_image_path("e1", CROW)
    for odd in ("Empidonax traillii/alnorum", "Larus (argentatus)", "Pärus major"):
        assert species_image_path_or_none("e1", odd) is None


async def test_whitespace_variants_are_refused_and_share_a_cache_key(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    base = f"/api/birdnet_go/{init_integration.entry_id}/media/species/"
    for suffix in ("%20", "%20%20", "%0A"):
        response = await client.get(f"{base}Corvus%20brachyrhynchos{suffix}")
        assert response.status == 400
    detection = _detection_id(mock_birdnet)
    response = await client.get(
        f"/api/birdnet_go/{init_integration.entry_id}/media/spectrogram/{detection}%0A"
    )
    assert response.status == 400
    for name in ("Corvus%20brachyrhynchos", "Corvus%20%20brachyrhynchos"):
        assert (await client.get(base + name)).status == 200
    assert len(_media_requests(mock_birdnet, "/media/image/")) == 1
    keys = [key[1:] for key in hass.data[DATA_MEDIA].items]
    assert keys == [("species", CROW)]


def _fake_media(upstream):
    @asynccontextmanager
    async def media_of(kind, ident, **kwargs):
        yield upstream

    return media_of


class _Audio:
    status = 200
    content_type = "audio/wav"
    content_length = None
    content_encoding = None
    headers: dict[str, str] = {}  # noqa: RUF012

    def __init__(self, release: asyncio.Event | None = None) -> None:
        self.release = release

    async def iter_chunks(self):
        yield b"RIFF"
        if self.release is not None:
            await self.release.wait()


async def test_audio_relays_are_capped(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    release = asyncio.Event()
    client = await hass_client()
    api = init_integration.runtime_data.client
    with patch.object(api, "media", _fake_media(_Audio(release))):
        listeners = [
            await client.get(_path(init_integration, "audio", 1))
            for _ in range(MEDIA_RELAYS)
        ]
        assert all(listener.status == 200 for listener in listeners)
        refused = await client.get(_path(init_integration, "audio", 1))
        assert refused.status == 503
        assert refused.headers["Retry-After"] == "5"
        assert refused.headers["Cache-Control"] == "no-store"
        release.set()
        for listener in listeners:
            assert await listener.read() == b"RIFF"
        # The slots are free again.
        again = await client.get(_path(init_integration, "audio", 1))
        assert again.status == 200
        assert await again.read() == b"RIFF"


async def test_stalled_listener_is_cut_off(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    client = await hass_client()
    api = init_integration.runtime_data.client
    real_write = web.StreamResponse.write
    stalled = asyncio.Event()

    async def write(self, data):
        if data == b"RIFF":
            stalled.set()
            await asyncio.Event().wait()  # a listener that never reads
        return await real_write(self, data)

    with (
        patch.object(api, "media", _fake_media(_Audio())),
        patch("custom_components.birdnet_go.http.MEDIA_WRITE_TIMEOUT", 0.05),
        patch.object(web.StreamResponse, "write", write),
    ):
        response = await client.get(_path(init_integration, "audio", 1))
        assert response.status == 200
        with pytest.raises(aiohttp.ClientError):  # the connection is dropped
            await response.read()
    assert stalled.is_set()
    slots = hass.data[DATA_MEDIA].relays[init_integration.entry_id]
    assert not slots.locked()
    assert slots._value == MEDIA_RELAYS


async def test_decoded_body_drops_upstream_lengths(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    class Gzipped(_Audio):
        status = 206
        content_length = 10  # the compressed size
        content_encoding = "gzip"
        headers = {  # noqa: RUF012
            "Content-Range": "bytes 0-9/10",
            "Accept-Ranges": "bytes",
        }

        async def iter_chunks(self):
            yield b"R" * 100

    client = await hass_client()
    api = init_integration.runtime_data.client
    with patch.object(api, "media", _fake_media(Gzipped())):
        response = await client.get(_path(init_integration, "audio", 1))
        assert await response.read() == b"R" * 100
    assert response.headers.get("Content-Length") != "10"
    assert "Content-Range" not in response.headers
    assert "Content-Encoding" not in response.headers


async def test_lengths_pass_through_without_encoding(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_client
) -> None:
    class Plain(_Audio):
        status = 206
        content_length = 4
        headers = {"Content-Range": "bytes 0-3/10"}  # noqa: RUF012

    client = await hass_client()
    api = init_integration.runtime_data.client
    with patch.object(api, "media", _fake_media(Plain())):
        response = await client.get(_path(init_integration, "audio", 1))
        assert await response.read() == b"RIFF"
    assert response.status == 206
    assert response.headers["Content-Length"] == "4"
    assert response.headers["Content-Range"] == "bytes 0-3/10"
