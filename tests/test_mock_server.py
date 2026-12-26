"""The mock BirdNET-Go server behaves as docs/api-contract.md describes."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import io
import json
import wave

import aiohttp
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.aiohttp_client import async_get_clientsession
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.api import BirdNetAuthError, BirdNetClient
from tests.mock_server.state import MODES, load_fixture

SECURED = ["password", "guest", "private"]
NAMES = {"Deck", "Front Yard", "Guest Gate"}
READ_PATHS = [
    "health",
    "ping",
    "streams/sources",
    "detections/recent",
    "detections",
    "analytics/species/daily",
    "analytics/species/summary",
    "analytics/sources",
    "analytics/time/daily",
    "analytics/sun",
    "sse/status",
]
AUTH_PATHS = [
    "auth/status",
    "system/info",
    "settings/realtime",
    "system/audio/sources",
]


@pytest.fixture
async def http(socket_enabled: None) -> AsyncIterator[aiohttp.ClientSession]:
    async with aiohttp.ClientSession(
        cookie_jar=aiohttp.CookieJar(unsafe=True),
        timeout=aiohttp.ClientTimeout(total=10),
    ) as session:
        yield session


def api(server, path: str) -> str:
    return f"{server.url}/api/v2/{path}"


async def sign_in(http, server, password: str | None = None) -> None:
    async with http.post(
        api(server, "auth/login"),
        json={
            "username": "birdnet-client",
            "password": password or server.password,
            "rememberBrowser": True,
        },
    ) as resp:
        assert resp.status == 200
        redirect = (await resp.json())["redirectUrl"]
    origin = server.url.removesuffix(server.config.base_path)
    async with http.get(origin + redirect, allow_redirects=False) as resp:
        assert resp.status == 302
        assert "_gothic_session" in resp.cookies


async def get_json(http, server, path: str, status: int = 200):
    async with http.get(api(server, path)) as resp:
        assert resp.status == status, path
        return await resp.json()


async def read_event(stream) -> tuple[str | None, object]:
    name: str | None = None
    async with asyncio.timeout(5):
        while True:
            line = (await stream.content.readline()).decode()
            assert line, "stream closed"
            line = line.rstrip("\n")
            if line.startswith("event: "):
                name = line.removeprefix("event: ")
            elif line.startswith("data: "):
                return name, json.loads(line.removeprefix("data: "))


@pytest.mark.parametrize("mock_birdnet", MODES, indirect=True)
async def test_access_matrix(mock_birdnet, http):
    mode = mock_birdnet.config.mode
    security = (await get_json(http, mock_birdnet, "app/config"))["security"]
    assert security["enabled"] is (mode != "open")
    assert security["accessAllowed"] is (mode == "open")
    assert security["privateMode"] is (mode == "private")

    for path in READ_PATHS:
        await get_json(http, mock_birdnet, path, 401 if mode == "private" else 200)
    for path in AUTH_PATHS:
        await get_json(http, mock_birdnet, path, 200 if mode == "open" else 401)


@pytest.mark.parametrize("mock_birdnet", SECURED, indirect=True)
async def test_login_session_logout(mock_birdnet, http):
    await sign_in(http, mock_birdnet)
    security = (await get_json(http, mock_birdnet, "app/config"))["security"]
    assert security["accessAllowed"] is True
    for path in READ_PATHS + AUTH_PATHS:
        await get_json(http, mock_birdnet, path)
    recent = await get_json(http, mock_birdnet, "detections/recent")
    assert recent[0]["source"]["displayName"] in NAMES

    async with http.post(api(mock_birdnet, "auth/logout")) as resp:
        assert resp.status == 200
    await get_json(http, mock_birdnet, "system/info", 401)

    await sign_in(http, mock_birdnet)
    mock_birdnet.expire_sessions()
    await get_json(http, mock_birdnet, "system/info", 401)


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_login_errors_and_single_use_code(mock_birdnet, http):
    url = api(mock_birdnet, "auth/login")
    for body, status, key in (
        ({"username": "birdnet-client", "password": "nope"}, 401, "invalid"),
        ({"username": "someone", "password": "birdnet"}, 401, "invalid"),
        ({"username": "birdnet-client"}, 400, "credentialsRequired"),
    ):
        async with http.post(url, json=body) as resp:
            assert resp.status == status
            assert key in (await resp.json())["error_key"]

    body = {"username": "birdnet-client", "password": "birdnet"}
    async with http.post(url, json=body) as resp:
        redirect = (await resp.json())["redirectUrl"]
    for status in (302, 401):
        async with http.get(mock_birdnet.url + redirect, allow_redirects=False) as resp:
            assert resp.status == status


async def test_csrf_and_bearer(mock_birdnet, http):
    probe = api(mock_birdnet, "detections/search")
    async with http.post(probe) as resp:
        assert resp.status == 403
    token = (await get_json(http, mock_birdnet, "app/config"))["csrfToken"]
    async with http.post(probe, headers={"X-CSRF-Token": token}) as resp:
        assert resp.status == 404

    mock_birdnet.set_mode("guest")
    stale = {"Authorization": "Bearer stale"}
    async with http.get(api(mock_birdnet, "health"), headers=stale) as resp:
        assert resp.status == 401


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_stripping(mock_birdnet, http):
    recent = await get_json(http, mock_birdnet, "detections/recent")
    assert recent
    assert all("source" not in row for row in recent)
    listed = await get_json(http, mock_birdnet, "detections?queryType=search&search=a")
    assert all("source" not in row for row in listed["data"])
    streams = (await get_json(http, mock_birdnet, "streams/sources"))["sources"]
    assert [s["name"] for s in streams] == [f"camera-{s['id'][:8]}" for s in streams]
    analytics = (await get_json(http, mock_birdnet, "analytics/sources"))["sources"]
    assert not NAMES & {row["name"] for row in analytics}

    async with (
        http.get(api(mock_birdnet, "detections/stream")) as detections,
        http.get(api(mock_birdnet, "streams/audio-level")) as audio,
    ):
        await mock_birdnet.wait_for_clients("detections")
        await mock_birdnet.wait_for_clients("audio")
        mock_birdnet.emit(source="Deck")
        mock_birdnet.emit_levels({"Deck": 42})
        assert (await read_event(detections))[0] == "connected"
        _, pending = await read_event(detections)
        assert pending[0]["source"] == ""
        assert pending[0]["sourceID"] == "rtsp_e0f5dcab"
        _, detection = await read_event(detections)
        assert detection["source"] == {"id": "rtsp_e0f5dcab"}
        _, levels = await read_event(audio)
        assert levels["levels"]["rtsp_e0f5dcab"]["name"] == "camera-rtsp_e0f"
        assert levels["levels"]["rtsp_e0f5dcab"]["level"] == 42


async def test_emit_new_species_updates_everything(mock_birdnet, http):
    async with http.get(api(mock_birdnet, "detections/stream")) as stream:
        await mock_birdnet.wait_for_clients()
        async with http.post(
            f"{mock_birdnet.url}/_mock/emit",
            json={"new_species": True, "source": "Deck"},
        ) as resp:
            emitted = await resp.json()
        assert [(await read_event(stream))[0] for _ in range(3)] == [
            "connected",
            "pending",
            "detection",
        ]

    assert emitted["isNewSpecies"] is True
    assert "daysSinceFirstSeen" not in emitted
    name = emitted["commonName"]
    newest = (await get_json(http, mock_birdnet, "detections/recent?limit=1"))[0]
    assert newest["id"] == emitted["id"]
    assert newest["isNewSpecies"] is True
    daily = await get_json(http, mock_birdnet, "analytics/species/daily")
    assert next(r for r in daily if r["common_name"] == name)["count"] == 1
    summary = await get_json(http, mock_birdnet, "analytics/species/summary")
    assert name in {r["common_name"] for r in summary}


@pytest.mark.parametrize(
    "mock_birdnet",
    [
        {
            "detection_interval": 0.02,
            "audio_interval": 0.02,
            "new_species_every": 3,
            "heartbeat_interval": 0.02,
        }
    ],
    indirect=True,
)
async def test_synthetic_streams(mock_birdnet, http):
    async with http.get(api(mock_birdnet, "detections/stream")) as stream:
        seen: list[dict] = []
        while len(seen) < 6:
            name, data = await read_event(stream)
            if name == "detection":
                seen.append(data)
    assert len({d["commonName"] for d in seen}) > 1
    assert len({d["source"]["id"] for d in seen}) > 1
    assert any(d.get("isNewSpecies") for d in seen)

    async with http.get(api(mock_birdnet, "streams/audio-level")) as stream:
        name, data = await read_event(stream)
    assert name is None
    assert data["type"] == "audio-level"


@pytest.mark.parametrize(
    "mock_birdnet", [{"mode": "password", "sound_card": True}], indirect=True
)
async def test_sound_card(mock_birdnet, http):
    """Sound cards: system/audio/sources and level frames, not streams/sources."""
    public = await get_json(http, mock_birdnet, "streams/sources")
    assert "audio_card" not in {s["type"] for s in public["sources"]}
    async with http.get(api(mock_birdnet, "streams/audio-level")) as stream:
        mock_birdnet.emit_levels({"Garden Mic": 30})
        _, frame = await read_event(stream)
    card = frame["levels"]["audio_card_5f1c9a2e"]
    assert card["name"] == "Audio Source"  # anonymous label for guests
    assert card["level"] == 30

    await sign_in(http, mock_birdnet)
    listing = await get_json(http, mock_birdnet, "system/audio/sources")
    (row,) = [s for s in listing["sources"] if s["type"] == "audio_card"]
    assert row == {
        "id": "audio_card_5f1c9a2e",
        "name": "Garden Mic",
        "type": "audio_card",
        "state": "running",
    }
    counts = await get_json(http, mock_birdnet, "analytics/sources")
    assert "Garden Mic" in {s["name"] for s in counts["sources"]}


async def test_mode_switch_and_disconnect_end_streams(mock_birdnet, http):
    for trigger in ("mode", "disconnect"):
        async with http.get(api(mock_birdnet, "detections/stream")) as stream:
            await mock_birdnet.wait_for_clients()
            async with http.post(
                f"{mock_birdnet.url}/_mock/{trigger}", json={"mode": "guest"}
            ) as resp:
                assert resp.status == 200
            async with asyncio.timeout(5):
                await stream.content.read()
    assert mock_birdnet.config.mode == "guest"


async def test_media(mock_birdnet, http):
    newest = (await get_json(http, mock_birdnet, "detections/recent"))[0]
    for path in (
        f"media/image/{newest['scientificName']}",
        f"spectrogram/{newest['id']}",
    ):
        async with http.get(api(mock_birdnet, path)) as resp:
            assert resp.status == 200
            assert resp.content_type == "image/png"
            assert (await resp.read()).startswith(b"\x89PNG")
    async with http.get(api(mock_birdnet, f"media/audio?id={newest['id']}")) as resp:
        assert resp.content_type == "audio/wav"
        with wave.open(io.BytesIO(await resp.read())) as clip:
            assert clip.getnframes() > 0
    async with http.get(api(mock_birdnet, "spectrogram/1")) as resp:
        assert resp.status == 404


@pytest.mark.parametrize(
    "mock_birdnet", [{"mode": "password", "base_path": "/birdnet/"}], indirect=True
)
async def test_configured_base_path(mock_birdnet, http):
    assert mock_birdnet.url.endswith("/birdnet")
    config = await get_json(http, mock_birdnet, "app/config")
    assert config["basePath"] == "/birdnet"
    await sign_in(http, mock_birdnet)
    await get_json(http, mock_birdnet, "system/info")


async def test_forwarded_prefix(mock_birdnet, http):
    headers = {"X-Forwarded-Prefix": "/proxied"}
    async with http.get(api(mock_birdnet, "app/config"), headers=headers) as resp:
        assert (await resp.json())["basePath"] == "/proxied"


async def test_payload_shapes_match_fixtures(mock_birdnet, http):
    for path, fixture in (
        ("detections/recent", "detections_recent"),
        ("analytics/species/daily", "species_daily"),
        ("analytics/species/summary", "species_summary_all"),
    ):
        got = (await get_json(http, mock_birdnet, path))[-1]
        assert set(load_fixture(fixture)[0]) - set(got) <= {"is_new_this_season"}


async def test_api_client_open_mode(hass, mock_birdnet):
    client = BirdNetClient(async_get_clientsession(hass), mock_birdnet.url)
    assert (await client.health())["status"] == "healthy"
    assert (await client.system_info())["hostname"] == "birdnet-mock"
    assert (await client.realtime_settings())["rtsp"]["streams"]
    assert await client.recent_detections()
    assert await client.species_daily()
    assert await client.species_summary()


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_api_client_private_mode(hass, mock_birdnet):
    client = BirdNetClient(async_get_clientsession(hass), mock_birdnet.url)
    with pytest.raises(BirdNetAuthError):
        await client.health()


@pytest.mark.parametrize("mock_birdnet", ["open", "password", "guest"], indirect=True)
async def test_integration_sets_up(hass, mock_birdnet):
    entry = MockConfigEntry(
        domain="birdnet_go",
        data={"host": mock_birdnet.host, "port": mock_birdnet.port},
        # Legacy, remove with B3: the v0.2.0 setup path still reads v1 data,
        # but the flow is now version 2 and B2 wires in the migration.
        version=2,
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    await mock_birdnet.wait_for_clients("detections")
    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
