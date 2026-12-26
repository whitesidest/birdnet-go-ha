"""How the integration behaves when the server misbehaves, and that caches stay bounded."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import timedelta
from unittest.mock import patch

import aiohttp
from homeassistant.config_entries import SOURCE_REAUTH
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.api import (
    BirdNetGoAuthError,
    BirdNetGoConnectionError,
    BirdNetGoTimeoutError,
    PendingDetection,
)
from custom_components.birdnet_go.const import DOMAIN
from custom_components.birdnet_go.event import _Classifier
from custom_components.birdnet_go.http import DATA_MEDIA, species_image_path
from custom_components.birdnet_go.websocket_api import DATA_QUERIES, async_sun
from tests.mock_server import media
from tests.mock_server.server import MockBirdNet
from tests.test_websocket_api import _event, _result, _wait_until

CROW = "Corvus brachyrhynchos"
COORDINATOR = "custom_components.birdnet_go.coordinator"


def _reauth_flows(hass: HomeAssistant) -> list:
    return [
        f
        for f in hass.config_entries.flow.async_progress_by_handler(DOMAIN)
        if f["context"]["source"] == SOURCE_REAUTH
    ]


async def _refresh(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Poll every tier now."""
    coordinator = entry.runtime_data.coordinator
    coordinator.tier_runs.health = None
    coordinator._slow_due = True
    await coordinator.async_refresh()
    await hass.async_block_till_done()


async def _subscribe(hass: HomeAssistant, hass_ws_client, **options) -> tuple:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "birdnet_go/subscribe", **options})
    assert (await client.receive_json())["success"]
    return client, (await _event(client))["snapshot"]


def _pending(source_id: str) -> PendingDetection:
    now = dt_util.utcnow()
    return PendingDetection(
        common_name="American Crow",
        scientific_name=CROW,
        status="active",
        source_id=source_id,
        source_name=None,
        first_detected=now,
        last_updated=now,
        hit_count=2,
    )


# --- polling ---------------------------------------------------------------------


async def test_optional_requests_keep_the_previous_values(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    runtime = init_integration.runtime_data
    before = runtime.coordinator.data
    down = BirdNetGoConnectionError("down")
    with (
        patch.object(runtime.client, "species_summary", side_effect=down),
        patch.object(runtime.client, "daily_counts", side_effect=down),
        patch.object(runtime.client, "sun", side_effect=down),
    ):
        await _refresh(hass, init_integration)
    after = runtime.coordinator.data
    assert runtime.coordinator.last_update_success
    assert after.species_week_count == before.species_week_count
    assert after.species_total == before.species_total
    assert after.daily_counts == before.daily_counts
    assert after.sun == before.sun


@pytest.mark.parametrize("method", ["species_summary", "species_daily"])
async def test_rejected_poll_asks_to_sign_in_again(
    hass: HomeAssistant, init_integration: MockConfigEntry, method: str
) -> None:
    client = init_integration.runtime_data.client
    with patch.object(client, method, side_effect=BirdNetGoAuthError("no")):
        await _refresh(hass, init_integration)
    assert len(_reauth_flows(hass)) == 1


@pytest.mark.parametrize(
    ("error", "asks"),
    [(BirdNetGoAuthError("no"), 1), (BirdNetGoConnectionError("down"), 0)],
)
async def test_session_check_failures(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    error: Exception,
    asks: int,
) -> None:
    client = init_integration.runtime_data.client
    with patch.object(client, "audio_sources", side_effect=error):
        await init_integration.runtime_data.coordinator._async_check_session()
        await hass.async_block_till_done()
    assert len(_reauth_flows(hass)) == asks


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_stream_with_a_changed_password_asks_to_sign_in_again(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    mock_birdnet.config.password = "changed"
    mock_birdnet.expire_sessions()
    mock_birdnet.disconnect_streams()
    await _wait_until(lambda: _reauth_flows(hass))


async def test_dates_fall_back_to_home_assistant_without_health(
    init_integration: MockConfigEntry,
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    coordinator._health = None
    assert coordinator.current_server_date() == dt_util.now().date()


async def test_remembered_ids_and_credits_stay_bounded(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    with (
        patch(f"{COORDINATOR}.SEEN_IDS_MAX", 2),
        patch(f"{COORDINATOR}.IMAGE_CREDITS_MAX", 2),
    ):
        for species in ("American Crow", "Black Phoebe", "House Finch"):
            sent = mock_birdnet.emit(species=species, source="Deck")
            await _wait_until(lambda ident=sent.id: coordinator.latest.id == ident)
    assert len(coordinator.image_credits) == 2
    assert next(reversed(coordinator._seen_ids)) == sent.id


async def test_live_levels_timer_outlives_all_but_the_last_subscriber(
    init_integration: MockConfigEntry,
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    first = coordinator.async_subscribe_live_levels(lambda levels: None)
    second = coordinator.async_subscribe_live_levels(lambda levels: None)
    first()
    first()  # unsubscribing twice must not take the other subscriber with it
    assert coordinator._unsub_live is not None
    second()
    assert coordinator._unsub_live is None


async def test_event_types_across_midnight_and_missing_history(
    init_integration: MockConfigEntry,
) -> None:
    runtime = init_integration.runtime_data
    classifier = _Classifier(runtime.coordinator)
    heard = runtime.coordinator.latest
    flagged = replace(heard, id=1, is_new_this_year=True, days_this_year=0)

    # The row already carries the flags, so the server is not asked.
    with patch.object(runtime.client, "recent_detections") as lookup:
        classifier._seen.clear()
        assert await classifier.async_type(flagged, False) == "new_this_year"
        assert await classifier.async_type(flagged, False) == "detection"
        # The next day it may be announced again.
        classifier._date -= timedelta(days=1)
        assert await classifier.async_type(flagged, False) == "new_this_year"
        # "New this year" since last week is not news any more.
        older = replace(flagged, id=3, scientific_name="Older avis", days_this_year=5)
        assert await classifier.async_type(older, False) == "detection"
    lookup.assert_not_called()

    # Without flags, and with the row not in the history yet, it stays ordinary.
    unknown = replace(
        heard,
        id=2,
        scientific_name="Testus novus",
        is_new_this_year=None,
        is_new_this_season=None,
    )
    with patch.object(runtime.client, "recent_detections", return_value=()):
        assert await classifier.async_type(unknown, False) == "detection"
    assert unknown.scientific_name not in classifier._seen


# --- what the cards are told -------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (BirdNetGoTimeoutError("slow"), "timeout"),
        (BirdNetGoConnectionError("down"), "cannot_connect"),
        (BirdNetGoAuthError("no"), "auth_failed"),
        (ValueError("odd"), "server_error"),
    ],
)
async def test_snapshot_says_why_the_server_is_offline(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_ws_client,
    error: Exception,
    code: str,
) -> None:
    client = init_integration.runtime_data.client
    with patch.object(client, "health", side_effect=error):
        await _refresh(hass, init_integration)
        _, snapshot = await _subscribe(hass, hass_ws_client)
    assert snapshot["server"]["online"] is False
    assert snapshot["server"]["error"]["code"] == code


async def test_snapshot_reports_an_unhealthy_server(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = init_integration.runtime_data.client
    degraded = replace(await client.health(), status="degraded")
    with patch.object(client, "health", return_value=degraded):
        await _refresh(hass, init_integration)
    _, snapshot = await _subscribe(hass, hass_ws_client)
    assert snapshot["server"]["online"] is False
    assert snapshot["server"]["error"] == {
        "code": "server_error",
        "message": "BirdNET-Go reports status degraded.",
    }


async def test_new_pending_subscriber_gets_what_is_pending(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_ws_client,
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    coordinator.pending = (
        _pending("rtsp://192.0.2.10/unknown"),
        _pending("rtsp_24de803e"),
    )
    client, _ = await _subscribe(hass, hass_ws_client, pending=True)
    event = await _event(client)
    assert event["type"] == "pending"
    # A stream URL never reaches the browser as a source.
    assert "192.0.2.10" not in str(event)
    assert event["pending"][1]["source"]["key"] == "front_yard"


async def test_sun_of_another_day_is_optional(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    client = init_integration.runtime_data.client
    day = init_integration.runtime_data.coordinator.data.server_date - timedelta(3)
    with patch.object(client, "sun", side_effect=BirdNetGoConnectionError("down")):
        assert await async_sun(hass, init_integration, day) is None
    with (
        patch.object(client, "sun", side_effect=BirdNetGoAuthError("no")),
        pytest.raises(BirdNetGoAuthError),
    ):
        await async_sun(hass, init_integration, day)


async def test_query_and_signature_caches_stay_bounded(
    hass: HomeAssistant, init_integration: MockConfigEntry, hass_ws_client
) -> None:
    client = await hass_ws_client(hass)
    today = init_integration.runtime_data.coordinator.data.server_date
    paths = [
        species_image_path(init_integration.entry_id, name)
        for name in (CROW, "Sayornis nigricans", "Haemorhous mexicanus")
    ]
    with (
        patch("custom_components.birdnet_go.websocket_api.QUERY_CACHE_MAX", 2),
        patch("custom_components.birdnet_go.websocket_api.SIGN_CACHE_MAX", 2),
    ):
        for days in (3, 5, 9):
            await _result(
                client,
                type="birdnet_go/activity/range",
                start_date=(today - timedelta(days)).isoformat(),
                end_date=today.isoformat(),
            )
        signed = await _result(client, type="birdnet_go/media/sign", paths=paths)
    assert len(signed["urls"]) == 3
    assert len(hass.data[DATA_QUERIES].items) <= 2


# --- media proxy -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "status"),
    [(BirdNetGoTimeoutError("slow"), 504), (BirdNetGoAuthError("no"), 502)],
)
async def test_media_upstream_errors(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_client,
    error: Exception,
    status: int,
) -> None:
    client = await hass_client()
    with patch.object(init_integration.runtime_data.client, "media", side_effect=error):
        response = await client.get(species_image_path(init_integration.entry_id, CROW))
    assert response.status == status
    assert response.headers["Cache-Control"] == "no-store"


async def test_expired_image_is_fetched_again(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    hass_client,
) -> None:
    client = await hass_client()
    path = species_image_path(init_integration.entry_id, CROW)
    assert (await client.get(path)).status == 200
    cache = hass.data[DATA_MEDIA]
    key = next(iter(cache.items))
    cache.items[key] = replace(cache.items[key], expires=0)
    response = await client.get(path)
    assert await response.read() == media.png(CROW)
    fetches = [r for r in mock_birdnet.requests if "/media/image/" in r["path"]]
    assert len(fetches) == 2
    assert cache.size == len(media.png(CROW))


class _Upstream:
    """An audio response that breaks off half way, or has the wrong type."""

    status = 200
    content_length = None
    content_encoding = None
    headers: dict[str, str] = {}  # noqa: RUF012

    def __init__(self, content_type: str) -> None:
        self.content_type = content_type

    async def iter_chunks(self) -> AsyncIterator[bytes]:
        yield b"RIFF"
        raise BirdNetGoConnectionError("cut off")


@pytest.mark.parametrize(
    ("content_type", "status"), [("audio/wav", 200), ("text/html", 502)]
)
async def test_broken_audio_stream(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    hass_client,
    content_type: str,
    status: int,
) -> None:
    @asynccontextmanager
    async def upstream(*args: object, **kwargs: object) -> AsyncIterator[_Upstream]:
        yield _Upstream(content_type)

    client = await hass_client()
    path = f"/api/birdnet_go/{init_integration.entry_id}/media/audio/1"
    with patch.object(init_integration.runtime_data.client, "media", upstream):
        response = await client.get(path)
        assert response.status == status
        if status == 200:
            # The headers were gone already: the body is cut short, not replaced.
            try:
                body = await response.read()
            except aiohttp.ClientError:
                body = b"RIFF"
            assert body == b"RIFF"
