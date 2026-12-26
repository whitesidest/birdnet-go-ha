"""WebSocket commands and the subscription (architecture.md §10).

Every response is validated against a schema that mirrors
``frontend/src/types/contract.ts``: every documented key must be present
(missing data is ``null``) and no undocumented key may appear.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)
import voluptuous as vol

from custom_components.birdnet_go.const import CONF_MIN_CONFIDENCE, DOMAIN
from custom_components.birdnet_go.websocket_api import Serializer, server_tz
from tests.mock_server.server import MockBirdNet

# --- contract schemas ------------------------------------------------------------


def _iso_datetime(value: Any) -> str:
    if not isinstance(value, str):
        raise vol.Invalid("expected a string")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise vol.Invalid("timestamp without an offset")
    return value


def _iso_date(value: Any) -> str:
    if not isinstance(value, str) or len(value) != 10:
        raise vol.Invalid("expected YYYY-MM-DD")
    date.fromisoformat(value)
    return value


def _media_path(kind: str) -> Any:
    def check(value: Any) -> str:
        if not isinstance(value, str) or not value.startswith("/api/birdnet_go/"):
            raise vol.Invalid("expected a media path")
        if f"/media/{kind}/" not in value:
            raise vol.Invalid(f"expected a {kind} path")
        return value

    return check


NUM = vol.Any(int, float)
OPT_NUM = vol.Any(None, int, float)
OPT_STR = vol.Any(None, str)
OPT_TS = vol.Any(None, _iso_datetime)
HOURS = vol.All([int], vol.Length(min=24, max=24))


def strict(schema: dict) -> vol.Schema:
    """Every key required, nothing extra."""
    return vol.Schema({vol.Required(k): v for k, v in schema.items()})


IMAGE_CREDIT = strict(
    {"author": OPT_STR, "license": OPT_STR, "license_url": OPT_STR, "provider": OPT_STR}
)
SPECIES = strict(
    {
        "scientific_name": str,
        "common_name": str,
        "species_code": OPT_STR,
        "image": _media_path("species"),
        "image_credit": vol.Any(None, IMAGE_CREDIT),
    }
)
SOURCE_REF = strict({"key": str, "name": str})
DETECTION = strict(
    {
        "id": int,
        "detected_at": _iso_datetime,
        "begin_time": OPT_TS,
        "end_time": OPT_TS,
        "species": SPECIES,
        "confidence": vol.All(NUM, vol.Range(min=0, max=1)),
        "source": vol.Any(None, SOURCE_REF),
        "verified": vol.Any(None, "unverified", "correct", "false_positive"),
        "locked": bool,
        "is_new_species": bool,
        "days_since_first_seen": vol.Any(None, int),
        "media": strict(
            {
                "spectrogram": vol.Any(None, _media_path("spectrogram")),
                "audio": vol.Any(None, _media_path("audio")),
            }
        ),
    }
)
SPECIES_STATS = strict(
    {
        "species": SPECIES,
        "count": int,
        "max_confidence": OPT_NUM,
        "avg_confidence": OPT_NUM,
        "first_heard": OPT_TS,
        "last_heard": OPT_TS,
        "hourly_counts": vol.Any(None, HOURS),
        "first_seen": OPT_TS,
        "is_new": bool,
    }
)
SUN = strict(
    {
        "date": _iso_date,
        "civil_dawn": int,
        "sunrise": int,
        "sunset": int,
        "civil_dusk": int,
    }
)
DAILY_COUNT = strict({"date": _iso_date, "count": int})
ACCESS_MODE = vol.Any("open", "password", "guest")

ENTRY_INFO = strict(
    {"entry_id": str, "title": str, "access_mode": ACCESS_MODE, "device_id": OPT_STR}
)
SERVER = strict(
    {
        "online": bool,
        "stream_connected": bool,
        "audio_stream_connected": vol.Any(None, bool),
        "version": OPT_STR,
        "build_date": OPT_TS,
        "database_status": OPT_STR,
        "started_at": OPT_TS,
        "cpu_percent": OPT_NUM,
        "memory_percent": OPT_NUM,
        "disk_used_percent": OPT_NUM,
        "disk_free_gb": OPT_NUM,
        "disk_total_gb": OPT_NUM,
        "last_update": OPT_TS,
        "error": vol.Any(
            None,
            strict(
                {
                    "code": vol.Any(
                        "cannot_connect", "timeout", "auth_failed", "server_error"
                    ),
                    "message": str,
                }
            ),
        ),
    }
)
SUMMARY = strict(
    {
        "date": _iso_date,
        "detections_today": int,
        "species_today": int,
        "detections_week": vol.Any(None, int),
        "species_week": vol.Any(None, int),
        "species_total": vol.Any(None, int),
        "new_species_today": [SPECIES],
        "top_species_today": vol.Any(None, strict({"species": SPECIES, "count": int})),
        "last_new_species": vol.Any(
            None, strict({"species": SPECIES, "first_seen": _iso_datetime})
        ),
    }
)
ACTIVITY = strict(
    {
        "days": vol.All([DAILY_COUNT], vol.Length(min=7, max=7)),
        "hourly_today": HOURS,
        "sun": vol.Any(None, SUN),
    }
)
SOURCE_STATE = strict(
    {
        "key": str,
        "name": str,
        "type": str,
        "device_id": OPT_STR,
        "present": bool,
        "active": bool,
        "last_detection": vol.Any(None, DETECTION),
        "detections_today": vol.Any(None, int),
        "level": vol.Any(None, int),
        "clipping": vol.Any(None, bool),
    }
)
SNAPSHOT = strict(
    {
        "entry": ENTRY_INFO,
        "server": SERVER,
        "summary": SUMMARY,
        "latest": vol.Any(None, DETECTION),
        "recent": vol.All([DETECTION], vol.Length(max=20)),
        "species_today": [SPECIES_STATS],
        "activity": ACTIVITY,
        "sources": [SOURCE_STATE],
    }
)
UPDATE_CHANGES = vol.Schema(
    {
        vol.Optional(k): v
        for k, v in {
            "entry": ENTRY_INFO,
            "server": SERVER,
            "summary": SUMMARY,
            "latest": vol.Any(None, DETECTION),
            "recent": [DETECTION],
            "species_today": [SPECIES_STATS],
            "activity": ACTIVITY,
            "sources": [SOURCE_STATE],
        }.items()
    }
)
PENDING = strict(
    {
        "species": SPECIES,
        "source": vol.Any(None, SOURCE_REF),
        "status": str,
        "first_detected": _iso_datetime,
        "last_updated": _iso_datetime,
        "hit_count": int,
    }
)
ENTRIES_RESPONSE = strict(
    {
        "entries": [
            strict(
                {
                    "entry_id": str,
                    "title": str,
                    "loaded": bool,
                    "access_mode": vol.Any(None, ACCESS_MODE),
                    "version": OPT_STR,
                }
            )
        ]
    }
)
SPECIES_RESPONSE = strict(
    {
        "period": vol.Any("today", "week", "all", "custom"),
        "start_date": vol.Any(None, _iso_date),
        "end_date": vol.Any(None, _iso_date),
        "species": [SPECIES_STATS],
        "species_count": int,
        "detections": int,
    }
)
DETECTIONS_RESPONSE = strict(
    {"detections": [DETECTION], "total": int, "limit": int, "offset": int}
)
ACTIVITY_DAY_RESPONSE = strict(
    {
        "date": _iso_date,
        "total": int,
        "hourly_totals": HOURS,
        "species": [SPECIES_STATS],
        "sun": vol.Any(None, SUN),
    }
)
ACTIVITY_RANGE_RESPONSE = strict(
    {
        "start_date": _iso_date,
        "end_date": _iso_date,
        "days": [DAILY_COUNT],
        "total": int,
    }
)
MEDIA_SIGN_RESPONSE = strict({"urls": {str: str}, "expires_at": _iso_datetime})


# --- helpers ---------------------------------------------------------------------


async def _wait_until(predicate) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)


async def _call(client, **msg) -> dict:
    await client.send_json_auto_id(msg)
    return await client.receive_json()


async def _result(client, **msg) -> Any:
    response = await _call(client, **msg)
    assert response["success"], response
    return response["result"]


async def _error(client, **msg) -> str:
    response = await _call(client, **msg)
    assert not response["success"], response
    return response["error"]["code"]


async def _event(client) -> dict:
    async with asyncio.timeout(5):
        message = await client.receive_json()
    assert message["type"] == "event", message
    return message["event"]


async def _event_of(client, kind: str) -> dict:
    """The next event of ``kind``, skipping others."""
    async with asyncio.timeout(5):
        while True:
            event = await _event(client)
            if event["type"] == kind:
                return event


def _today(entry: MockConfigEntry) -> date:
    return entry.runtime_data.coordinator.data.server_date


# --- entry selection and errors ----------------------------------------------------


async def test_entries(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    other = MockConfigEntry(domain=DOMAIN, title="Cabin", data={}, version=2)
    other.add_to_hass(hass)
    client = await hass_ws_client(hass)

    result = ENTRIES_RESPONSE(await _result(client, type="birdnet_go/entries"))
    by_id = {e["entry_id"]: e for e in result["entries"]}
    assert by_id[init_integration.entry_id] == {
        "entry_id": init_integration.entry_id,
        "title": "BirdNET-Go",
        "loaded": True,
        "access_mode": "open",
        "version": by_id[init_integration.entry_id]["version"],
    }
    assert by_id[init_integration.entry_id]["version"]
    assert by_id[other.entry_id]["loaded"] is False
    assert by_id[other.entry_id]["access_mode"] is None

    # Extra keys are rejected even on a command without fields.
    assert await _error(client, type="birdnet_go/entries", bogus=1) == "invalid_format"


async def test_entry_selection_errors(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/species", entry_id="nope") == "not_found"
    )
    other = MockConfigEntry(domain=DOMAIN, title="Cabin", data={}, version=2)
    other.add_to_hass(hass)
    assert (
        await _error(client, type="birdnet_go/species", entry_id=other.entry_id)
        == "not_loaded"
    )
    # One loaded entry is still picked when entry_id is left out.
    await _result(client, type="birdnet_go/species")

    second = MockConfigEntry(domain=DOMAIN, title="Third", data={}, version=2)
    second.add_to_hass(hass)
    second.mock_state(hass, ConfigEntryState.LOADED)
    assert await _error(client, type="birdnet_go/species") == "entry_required"


async def test_no_entries(hass: HomeAssistant, hass_ws_client, mock_birdnet) -> None:
    from homeassistant.setup import async_setup_component

    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    assert await _error(client, type="birdnet_go/detections") == "not_found"
    assert (await _result(client, type="birdnet_go/entries")) == {"entries": []}


async def test_unavailable_server(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    await mock_birdnet.stop()
    assert await _error(client, type="birdnet_go/detections") == "unavailable"


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_rejected_credentials(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    mock_birdnet.config.password = "changed"
    mock_birdnet.expire_sessions()
    assert (
        await _error(
            client,
            type="birdnet_go/activity/range",
            start_date="2026-01-01",
            end_date="2026-01-03",
        )
        == "auth_failed"
    )


# --- birdnet_go/species ------------------------------------------------------------


async def test_species_periods(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    today = _today(init_integration)
    before = len(mock_birdnet.requests)

    result = SPECIES_RESPONSE(await _result(client, type="birdnet_go/species"))
    assert result["period"] == "today"
    assert result["start_date"] == result["end_date"] == today.isoformat()
    counts = [row["count"] for row in result["species"]]
    assert counts == sorted(counts, reverse=True)
    assert result["detections"] == sum(counts)
    assert all(row["hourly_counts"] is not None for row in result["species"])
    assert all(row["avg_confidence"] is None for row in result["species"])

    week = SPECIES_RESPONSE(
        await _result(client, type="birdnet_go/species", period="week", limit=3)
    )
    assert week["start_date"] == (today - timedelta(days=6)).isoformat()
    assert len(week["species"]) == 3
    assert week["species_count"] > 3
    assert all(row["hourly_counts"] is None for row in week["species"])

    everything = SPECIES_RESPONSE(
        await _result(client, type="birdnet_go/species", period="all")
    )
    assert everything["start_date"] is None
    assert everything["end_date"] is None
    assert everything["species_count"] >= week["species_count"]
    # today, week and all are answered from coordinator data.
    assert len(mock_birdnet.requests) == before


async def test_species_custom_dates_are_cached(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    today = _today(init_integration)
    start = (today - timedelta(days=3)).isoformat()

    def summary_requests() -> int:
        return sum(
            1
            for r in mock_birdnet.requests
            if r["path"].endswith("/species/summary") and r["query"].get("start_date")
        )

    before = summary_requests()
    msg = {"type": "birdnet_go/species", "start_date": start, "end_date": str(today)}
    result = SPECIES_RESPONSE(await _result(client, **msg))
    assert result["period"] == "custom"
    assert result["start_date"] == start
    SPECIES_RESPONSE(await _result(client, **msg))
    assert summary_requests() == before + 1

    # Equal dates ask species/daily for that day.
    yesterday = (today - timedelta(days=1)).isoformat()
    day = SPECIES_RESPONSE(
        await _result(
            client, type="birdnet_go/species", start_date=yesterday, end_date=yesterday
        )
    )
    assert any(
        r["path"].endswith("/species/daily") and r["query"].get("date") == yesterday
        for r in mock_birdnet.requests
    )
    assert all(row["hourly_counts"] is not None for row in day["species"])


@pytest.mark.parametrize(
    "extra",
    [
        {"period": "month"},
        {"limit": 0},
        {"limit": 501},
        {"start_date": "2026-01-02"},
        {"start_date": "2026-01-05", "end_date": "2026-01-01"},
        {"start_date": "not a date", "end_date": "2026-01-01"},
        {"surprise": True},
    ],
)
async def test_species_schema(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client, extra
) -> None:
    client = await hass_ws_client(hass)
    assert await _error(client, type="birdnet_go/species", **extra) == "invalid_format"


# --- birdnet_go/detections ---------------------------------------------------------


async def test_detections(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    result = DETECTIONS_RESPONSE(
        await _result(client, type="birdnet_go/detections", limit=5)
    )
    assert len(result["detections"]) == 5
    assert result["limit"] == 5
    assert result["offset"] == 0
    assert result["total"] >= 5
    first = result["detections"][0]
    assert first["source"]["key"]
    assert first["media"]["audio"].endswith(f"/media/audio/{first['id']}")

    crow = DETECTIONS_RESPONSE(
        await _result(
            client,
            type="birdnet_go/detections",
            species="Corvus brachyrhynchos",
            source="front_yard",
            min_confidence=0.5,
            limit=3,
            offset=1,
        )
    )
    assert all(
        d["species"]["scientific_name"] == "Corvus brachyrhynchos"
        for d in crow["detections"]
    )
    assert all(d["source"]["key"] == "front_yard" for d in crow["detections"])
    last = mock_birdnet.requests[-1]
    assert last["query"]["source"] == "Front Yard"
    assert last["query"]["confidence"] == ">=50"
    assert last["query"]["offset"] == "1"


async def test_detections_source_errors(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/detections", source="nowhere")
        == "unknown_source"
    )


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_mode(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/detections", source="front_yard")
        == "not_supported"
    )
    result = DETECTIONS_RESPONSE(await _result(client, type="birdnet_go/detections"))
    assert all(d["source"] is None for d in result["detections"])

    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    snapshot = SNAPSHOT((await _event(client))["snapshot"])
    assert snapshot["sources"] == []
    assert snapshot["entry"]["access_mode"] == "guest"


async def test_detections_honour_the_option_floor(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, options={CONF_MIN_CONFIDENCE: 0.9}
    )
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)
    result = DETECTIONS_RESPONSE(
        await _result(client, type="birdnet_go/detections", min_confidence=0.2)
    )
    assert all(d["confidence"] >= 0.9 for d in result["detections"])
    assert mock_birdnet.requests[-1]["query"]["confidence"] == ">=90"


@pytest.mark.parametrize(
    "extra",
    [
        {"limit": 101},
        {"offset": -1},
        {"min_confidence": 1.5},
        {"end_date": "2026-01-01"},
        {"source": ""},
    ],
)
async def test_detections_schema(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client, extra
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/detections", **extra) == "invalid_format"
    )


# --- birdnet_go/activity/day -------------------------------------------------------


async def test_activity_day(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    data = init_integration.runtime_data.coordinator.data

    today = ACTIVITY_DAY_RESPONSE(await _result(client, type="birdnet_go/activity/day"))
    assert today["date"] == data.server_date.isoformat()
    assert today["total"] == data.detections_today
    assert today["hourly_totals"] == list(data.hourly_today)

    # A past day comes from species/daily for that date.
    past = (data.server_date - timedelta(days=2)).isoformat()
    result = ACTIVITY_DAY_RESPONSE(
        await _result(client, type="birdnet_go/activity/day", date=past)
    )
    assert result["date"] == past
    assert result["total"] > 0
    assert sum(result["hourly_totals"]) == result["total"]
    assert result["sun"]["date"] == past
    assert all(row["first_heard"].startswith(past) for row in result["species"])

    future = (data.server_date + timedelta(days=1)).isoformat()
    assert (
        await _error(client, type="birdnet_go/activity/day", date=future)
        == "invalid_format"
    )
    assert (
        await _error(client, type="birdnet_go/activity/day", date="yesterday")
        == "invalid_format"
    )


# --- birdnet_go/activity/range -----------------------------------------------------


async def test_activity_range(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    data = init_integration.runtime_data.coordinator.data
    before = len(mock_birdnet.requests)

    default = ACTIVITY_RANGE_RESPONSE(
        await _result(client, type="birdnet_go/activity/range")
    )
    assert len(default["days"]) == 7
    assert default["end_date"] == data.server_date.isoformat()
    assert default["total"] == data.detections_week
    assert len(mock_birdnet.requests) == before

    month = ACTIVITY_RANGE_RESPONSE(
        await _result(
            client,
            type="birdnet_go/activity/range",
            days=30,
            species="Corvus brachyrhynchos",
        )
    )
    assert len(month["days"]) == 30
    dates = [row["date"] for row in month["days"]]
    assert dates == sorted(dates)
    crows = sum(
        1
        for d in mock_birdnet.state.detections
        if d.scientific_name == "Corvus brachyrhynchos"
        and d.when.date() >= data.server_date - timedelta(days=29)
    )
    assert month["total"] == crows
    assert mock_birdnet.requests[-1]["query"]["species"] == "Corvus brachyrhynchos"

    dated = ACTIVITY_RANGE_RESPONSE(
        await _result(
            client,
            type="birdnet_go/activity/range",
            start_date="2026-01-01",
            end_date="2026-01-03",
        )
    )
    assert [r["date"] for r in dated["days"]] == [
        "2026-01-01",
        "2026-01-02",
        "2026-01-03",
    ]


@pytest.mark.parametrize(
    "extra",
    [
        {"days": 0},
        {"days": 91},
        {"start_date": "2026-01-01", "end_date": "2026-06-01"},
        {"start_date": "2026-01-01"},
    ],
)
async def test_activity_range_schema(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client, extra
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/activity/range", **extra)
        == "invalid_format"
    )


# --- birdnet_go/media/sign ---------------------------------------------------------


async def test_media_sign(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    entry_id = init_integration.entry_id
    paths = [
        f"/api/birdnet_go/{entry_id}/media/species/Corvus%20brachyrhynchos",
        f"/api/birdnet_go/{entry_id}/media/spectrogram/84998",
    ]
    result = MEDIA_SIGN_RESPONSE(
        await _result(client, type="birdnet_go/media/sign", paths=paths)
    )
    assert set(result["urls"]) == set(paths)
    for path, url in result["urls"].items():
        assert url.startswith(f"{path}?authSig=")
    expires = datetime.fromisoformat(result["expires_at"])
    assert timedelta(hours=23) < expires - dt_util.now() <= timedelta(hours=24)

    # The same user asking again gets the same URLs (browser caching).
    again = await _result(client, type="birdnet_go/media/sign", paths=paths[:1])
    assert again["urls"][paths[0]] == result["urls"][paths[0]]


@pytest.mark.parametrize(
    "path",
    [
        "/api/birdnet_go/{entry}/media/species/..%2F..%2Fconfig",
        "/api/birdnet_go/{entry}/media/spectrogram/0",
        "/api/birdnet_go/{entry}/media/audio/12a",
        "/api/birdnet_go/{entry}/media/other/1",
        "/api/birdnet_go/{entry}/media/audio/1?x=1",
        "/api/birdnet_go/unknown/media/audio/1",
        "https://evil.example/api/birdnet_go/{entry}/media/audio/1",
        "/api/hassio/{entry}/media/audio/1",
        "/api/birdnet_go/{entry}/media/audio/1%0A",
        "/api/birdnet_go/{entry}/media/audio/1\n",
        "/api/birdnet_go/{entry}/media/species/Corvus%20brachyrhynchos%20",
        "/api/birdnet_go/{entry}/media/species/Empidonax%20traillii%2Falnorum",
    ],
)
async def test_media_sign_omits_other_paths(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client, path
) -> None:
    """An invalid path is left out; the valid ones in the batch are signed."""
    client = await hass_ws_client(hass)
    good = f"/api/birdnet_go/{init_integration.entry_id}/media/audio/1"
    bad = path.format(entry=init_integration.entry_id)
    result = await _result(client, type="birdnet_go/media/sign", paths=[good, bad])
    assert set(result["urls"]) == {good}
    assert result["urls"][good].startswith(f"{good}?authSig=")


async def test_media_sign_nothing_valid(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    result = await _result(
        client, type="birdnet_go/media/sign", paths=["/api/hassio/x/media/audio/1"]
    )
    assert result["urls"] == {}
    expires = datetime.fromisoformat(result["expires_at"])
    assert expires > dt_util.now()


async def test_media_sign_schema(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    good = f"/api/birdnet_go/{init_integration.entry_id}/media/audio/1"
    assert (
        await _error(client, type="birdnet_go/media/sign", paths=[]) == "invalid_format"
    )
    assert (
        await _error(client, type="birdnet_go/media/sign", paths=[good] * 101)
        == "invalid_format"
    )


# --- birdnet_go/subscribe ----------------------------------------------------------


async def test_subscribe_snapshot_then_update(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "birdnet_go/subscribe", "entry_id": init_integration.entry_id}
    )
    result = await client.receive_json()
    assert result["success"]
    assert result["result"] is None

    first = await _event(client)
    assert first["type"] == "snapshot"
    snapshot = SNAPSHOT(first["snapshot"])
    assert snapshot["entry"]["entry_id"] == init_integration.entry_id
    assert snapshot["entry"]["device_id"]
    assert snapshot["server"]["online"] is True
    assert snapshot["server"]["error"] is None
    assert snapshot["sources"]
    names = [s["name"] for s in snapshot["sources"]]
    assert names == sorted(names, key=str.casefold)
    assert all(s["device_id"] for s in snapshot["sources"])
    assert snapshot["latest"] == snapshot["recent"][0]

    sent = mock_birdnet.emit(species="American Crow", source="Front Yard")
    update = await _event_of(client, "update")
    changes = UPDATE_CHANGES(update["changes"])
    assert changes["latest"]["id"] == sent.id
    assert changes["latest"]["source"] == {"key": "front_yard", "name": "Front Yard"}
    assert changes["latest"]["species"]["image_credit"]["author"] == "Mock Author"
    assert changes["recent"][0]["id"] == sent.id
    front = next(s for s in changes["sources"] if s["key"] == "front_yard")
    assert front["active"] is True
    assert front["last_detection"]["id"] == sent.id
    # Sections are replaced wholesale; unchanged ones are not sent.
    assert "summary" not in changes
    assert "entry" not in changes


async def test_subscribe_refresh_and_server_offline(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    snapshot = (await _event(client))["snapshot"]

    await mock_birdnet.stop()
    coordinator = init_integration.runtime_data.coordinator
    coordinator.tier_runs.health = None
    await coordinator.async_refresh()
    async with asyncio.timeout(5):
        while True:
            update = await _event_of(client, "update")
            changes = UPDATE_CHANGES(update["changes"])
            # Losing the streams reports first; the failed poll follows.
            if "server" in changes and not changes["server"]["online"]:
                break
    assert changes["server"]["stream_connected"] is False
    assert changes["server"]["error"]["code"] == "cannot_connect"
    # Data sections keep their last values.
    assert "summary" not in changes
    assert "species_today" not in changes
    assert snapshot["summary"]["date"]


async def test_subscribe_levels_and_pending(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    await mock_birdnet.wait_for_clients("audio")
    await _wait_until(lambda: coordinator.audio_stream_connected)

    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "birdnet_go/subscribe", "levels": True, "pending": True}
    )
    assert (await client.receive_json())["success"]
    assert (await _event(client))["type"] == "snapshot"

    mock_birdnet.emit_levels({"Front Yard": 47})
    await _wait_until(lambda: "front_yard" in coordinator._live_windows)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
    levels = await _event_of(client, "levels")
    assert levels["levels"]["front_yard"] == {"level": 47, "clipping": False}

    mock_birdnet.emit(species="American Crow", source="Front Yard")
    pending = await _event_of(client, "pending")
    assert len(pending["pending"]) == 1
    item = PENDING(pending["pending"][0])
    assert item["source"] == {"key": "front_yard", "name": "Front Yard"}
    assert item["species"]["species_code"] is None
    emptied = await _event_of(client, "pending")
    assert emptied["pending"] == []


async def test_subscribe_entity_window_updates_sources(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    await mock_birdnet.wait_for_clients("audio")
    await _wait_until(lambda: coordinator.audio_stream_connected)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    await _event(client)

    mock_birdnet.emit_levels({"Deck": 33})
    await _wait_until(lambda: "deck" in coordinator._entity_windows)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=11))
    update = await _event_of(client, "update")
    deck = next(s for s in update["changes"]["sources"] if s["key"] == "deck")
    assert deck["level"] == 33
    assert deck["clipping"] is False


async def test_subscribe_closed_on_reload_and_removal(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    await _event(client)

    assert await hass.config_entries.async_reload(init_integration.entry_id)
    closed = await _event_of(client, "closed")
    assert closed == {"type": "closed", "reason": "unloaded"}

    # A new subscription starts with a new snapshot; removal says so.
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    assert (await _event(client))["type"] == "snapshot"
    await hass.config_entries.async_remove(init_integration.entry_id)
    closed = await _event_of(client, "closed")
    assert closed == {"type": "closed", "reason": "removed"}


async def test_subscribe_closed_on_plain_unload(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    assert (await client.receive_json())["success"]
    await _event(client)

    assert await hass.config_entries.async_unload(init_integration.entry_id)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=3))
    closed = await _event_of(client, "closed")
    assert closed["reason"] == "unloaded"


async def test_unsubscribe_stops_updates(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_ws_client,
) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe"})
    subscribed = await client.receive_json()
    await _event(client)
    await client.send_json_auto_id(
        {"type": "unsubscribe_events", "subscription": subscribed["id"]}
    )
    assert (await client.receive_json())["success"]

    mock_birdnet.emit(species="American Crow", source="Front Yard")
    coordinator = init_integration.runtime_data.coordinator
    await _wait_until(lambda: coordinator.latest.common_name == "American Crow")
    await hass.async_block_till_done()
    # The next message is the reply to this ping, not an update.
    pong = await _call(client, type="ping")
    assert pong["type"] == "pong"


async def test_subscribe_schema(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    assert (
        await _error(client, type="birdnet_go/subscribe", levels="sometimes")
        == "invalid_format"
    )
    assert (
        await _error(client, type="birdnet_go/subscribe", sections=["x"])
        == "invalid_format"
    )


@pytest.mark.parametrize(
    ("home", "offset", "summer"),
    [
        # Same place as the server: July is on summer time.
        ("America/Los_Angeles", -8, "-07:00"),
        # Elsewhere: all that is known is the server's offset.
        ("UTC", -8, "-08:00"),
    ],
)
async def test_past_dates_follow_daylight_saving(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    home: str,
    offset: int,
    summer: str,
) -> None:
    await hass.config.async_set_time_zone(home)
    coordinator = init_integration.runtime_data.coordinator
    stamp = datetime(2026, 12, 26, 12, tzinfo=timezone(timedelta(hours=offset)))
    coordinator.data = replace(
        coordinator.data, health=replace(coordinator.data.health, timestamp=stamp)
    )
    zone = server_tz(coordinator)
    assert datetime(2026, 7, 1, 6, tzinfo=zone).isoformat().endswith(summer)
    assert datetime(2026, 12, 1, 6, tzinfo=zone).isoformat().endswith("-08:00")


async def test_species_image_is_null_for_names_the_proxy_refuses(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    serializer = Serializer.for_entry(init_integration)
    entry_id = init_integration.entry_id
    crow = serializer.species("Corvus brachyrhynchos", "American Crow", "amecro")
    assert crow["image"] == (
        f"/api/birdnet_go/{entry_id}/media/species/Corvus%20brachyrhynchos"
    )
    for odd in ("Empidonax traillii/alnorum", "Larus (argentatus)", "Pärus major"):
        assert serializer.species(odd, odd, None)["image"] is None
