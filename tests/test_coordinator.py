"""Coordinator tiers, push state and the new-species rule (§7)."""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
    async_fire_time_changed,
)

from custom_components.birdnet_go.api import AccessMode, Detection, SourceInfo
from custom_components.birdnet_go.const import (
    CONF_MIN_CONFIDENCE,
    EVENT_DETECTION,
    EVENT_NEW_SPECIES,
    SIGNAL_DETECTION,
    SIGNAL_PENDING,
)
from custom_components.birdnet_go.coordinator import BirdNetGoCoordinator
from tests.mock_server.server import MockBirdNet


async def _wait_until(predicate) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)


def _coordinator(entry: MockConfigEntry) -> BirdNetGoCoordinator:
    return entry.runtime_data.coordinator


def _requests(mock: MockBirdNet, suffix: str) -> list[dict]:
    return [r for r in mock.requests if r["path"].endswith(suffix)]


def _detection(**overrides) -> Detection:
    values = {
        "id": 900001,
        "detected_at": dt_util.now(),
        "scientific_name": "Testus novus",
        "common_name": "Test Bird",
        "confidence": 0.9,
        "is_new_species": True,
    }
    values.update(overrides)
    return Detection(**values)


# --- polling tiers -------------------------------------------------------------


async def test_week_data_comes_from_a_date_ranged_summary(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    """Regression: v0.2.0 showed all-time counts as "this week"."""
    data = _coordinator(init_integration).data
    today = data.server_date
    week_start = today - timedelta(days=6)

    ranged = [
        r
        for r in _requests(mock_birdnet, "/analytics/species/summary")
        if r["query"].get("start_date")
    ]
    assert ranged
    assert ranged[-1]["query"] == {
        "start_date": week_start.isoformat(),
        "end_date": today.isoformat(),
    }
    week = [
        r
        for r in mock_birdnet.state.summary_week
        if week_start <= datetime.fromisoformat(r["last_heard"]).date() <= today
        and r["count"] > 0
    ]
    assert data.species_week_count == len(week)
    assert data.species_total == len(mock_birdnet.state.summary_all)

    assert [d.date for d in data.daily_counts] == [
        week_start + timedelta(days=n) for n in range(7)
    ]
    assert data.detections_week == sum(d.count for d in data.daily_counts)
    daily = _requests(mock_birdnet, "/analytics/time/daily")[-1]["query"]
    assert daily == {
        "start_date": week_start.isoformat(),
        "end_date": today.isoformat(),
    }

    assert hass.states.get("sensor.birdnet_go_species_this_week").state == str(
        len(week)
    )


async def test_today_and_derived_values(
    init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    data = _coordinator(init_integration).data
    daily = [r for r in mock_birdnet.state.daily if r["count"] > 0]
    assert data.species_today_count == len(daily)
    assert data.detections_today == sum(r["count"] for r in daily)
    counts = [s.count for s in data.species_today]
    assert counts == sorted(counts, reverse=True)
    assert data.top_species_today == data.species_today[0]
    assert sum(data.hourly_today) == data.detections_today
    assert data.new_species_today == ()
    assert data.last_new_species is not None
    assert data.started_at is not None
    assert data.sun is not None


async def test_per_source_counts_are_summed_by_name(
    init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    counts = _coordinator(init_integration).data.source_counts_today
    expected: dict[str, int] = {}
    keys = {"Deck": "deck", "Front Yard": "front_yard", "Guest Gate": "guest_gate"}
    for row in mock_birdnet.state.analytics_sources_week:
        if row["name"] in keys:
            key = keys[row["name"]]
            expected[key] = expected.get(key, 0) + row["count"]
    assert counts == expected
    # "Alley" is in the analytics history only: it never becomes a source.
    assert "alley" not in _coordinator(init_integration).registry


async def test_health_tier_is_rate_limited(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    before = len(_requests(mock_birdnet, "/health"))
    daily_before = len(_requests(mock_birdnet, "/analytics/species/daily"))
    await coordinator.async_refresh()
    assert len(_requests(mock_birdnet, "/health")) == before
    assert len(_requests(mock_birdnet, "/analytics/species/daily")) == daily_before + 1


async def test_started_at_is_held_steady(
    init_integration: MockConfigEntry,
) -> None:
    coordinator = _coordinator(init_integration)
    started = coordinator.data.started_at
    coordinator.tier_runs.health = None
    await coordinator.async_refresh()
    assert coordinator.data.started_at == started


async def test_failing_health_marks_update_failed(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    await mock_birdnet.stop()
    coordinator.tier_runs.health = None
    await coordinator.async_refresh()
    assert not coordinator.last_update_success
    assert hass.states.get("binary_sensor.birdnet_go_online").state == "off"
    assert hass.states.get("sensor.birdnet_go_species_today").state == "unavailable"


# --- push ------------------------------------------------------------------------


async def test_backfill_fills_recent_and_per_source(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    assert len(coordinator.recent) == min(50, len(mock_birdnet.state.detections))
    assert set(coordinator.last_by_source) == {"deck", "front_yard", "guest_gate"}
    assert coordinator.latest == coordinator.recent[0]
    assert hass.states.get("sensor.deck_last_species").state not in (
        "unknown",
        "unavailable",
    )


async def test_pushed_detection_updates_state_and_fires(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    detections = async_capture_events(hass, EVENT_DETECTION)
    new_species = async_capture_events(hass, EVENT_NEW_SPECIES)
    signals: list[tuple] = []
    async_dispatcher_connect(
        hass,
        SIGNAL_DETECTION.format(init_integration.entry_id),
        lambda *args: signals.append(args),
    )

    sent = mock_birdnet.emit(species="American Crow", source="Front Yard")
    await _wait_until(lambda: detections)
    await hass.async_block_till_done()

    payload = detections[0].data
    assert payload["detection_id"] == sent.id
    assert payload["source"] == "Front Yard"
    assert payload["source_key"] == "front_yard"
    assert payload["entry_id"] == init_integration.entry_id
    assert payload["is_new_species"] is False
    assert payload["days_since_first_seen"] == 163
    assert payload["timestamp"] == payload["detected_at"]
    assert not new_species
    assert coordinator.latest.id == sent.id
    assert coordinator.last_by_source["front_yard"].id == sent.id
    assert coordinator.recent[0].id == sent.id
    assert signals[0][1:] == ("front_yard", False)
    assert hass.states.get("sensor.front_yard_last_species").state == "American Crow"
    assert coordinator.image_credits[sent.scientific_name].author_name == "Mock Author"

    # The same id again (for example from backfill) is dropped.
    coordinator.async_handle_detection(coordinator.latest)
    await hass.async_block_till_done()
    assert len(detections) == 1


async def test_new_species_announced_once_per_day(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    """Regression: v0.2.0 tested daysSinceFirstSeen == 0, which never matched."""
    coordinator = _coordinator(init_integration)
    detections = async_capture_events(hass, EVENT_DETECTION)
    new_species = async_capture_events(hass, EVENT_NEW_SPECIES)

    first = mock_birdnet.emit(new_species=True, source="Deck")
    await _wait_until(lambda: len(detections) == 1)
    assert len(new_species) == 1
    assert new_species[0].data["detection_id"] == first.id
    assert new_species[0].data["is_new_species"] is True
    assert new_species[0].data["days_since_first_seen"] is None
    assert coordinator._slow_due

    # Later the same day: still flagged upstream, but an ordinary detection.
    mock_birdnet.emit(species=first.common_name, source="Deck")
    await _wait_until(lambda: len(detections) == 2)
    assert detections[1].data["is_new_species"] is True
    assert len(new_species) == 1

    # A restart must not announce it again: the set is seeded from today.
    assert await hass.config_entries.async_reload(init_integration.entry_id)
    await hass.async_block_till_done()
    await mock_birdnet.wait_for_clients("detections")
    await _wait_until(lambda: _coordinator(init_integration).stream_connected)
    data = _coordinator(init_integration).data
    assert first.common_name in {s.common_name for s in data.new_species_today}
    mock_birdnet.emit(species=first.common_name, source="Deck")
    await _wait_until(lambda: len(detections) == 3)
    assert len(new_species) == 1


async def test_new_species_rule_edges(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    coordinator = _coordinator(init_integration)
    new_species = async_capture_events(hass, EVENT_NEW_SPECIES)

    # A positive daysSinceFirstSeen describes history, not a first today.
    coordinator.async_handle_detection(_detection(id=1, days_since_first_seen=3))
    # Without isNewSpecies nothing is new.
    coordinator.async_handle_detection(
        _detection(id=2, scientific_name="Other bird", is_new_species=False)
    )
    await hass.async_block_till_done()
    assert not new_species

    coordinator.async_handle_detection(_detection(id=3, days_since_first_seen=0))
    await hass.async_block_till_done()
    assert len(new_species) == 1

    # A new server date clears the announced set.
    coordinator._announced_date = coordinator.current_server_date() - timedelta(days=1)
    coordinator.async_handle_detection(_detection(id=4))
    await hass.async_block_till_done()
    assert len(new_species) == 2


async def test_detection_requests_a_debounced_refresh(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    detections = async_capture_events(hass, EVENT_DETECTION)
    before = len(_requests(mock_birdnet, "/analytics/species/daily"))
    for _ in range(3):
        mock_birdnet.emit(source="Deck")
    await _wait_until(lambda: len(detections) == 3)
    await hass.async_block_till_done()
    assert len(_requests(mock_birdnet, "/analytics/species/daily")) == before

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=16))
    await hass.async_block_till_done()
    await _wait_until(
        lambda: len(_requests(mock_birdnet, "/analytics/species/daily")) == before + 1
    )


async def test_min_confidence_floor(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    mock_config_entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(
        mock_config_entry, options={CONF_MIN_CONFIDENCE: 0.9}
    )
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    await mock_birdnet.wait_for_clients("detections")
    coordinator = _coordinator(mock_config_entry)
    assert all(d.confidence >= 0.9 for d in coordinator.recent)

    detections = async_capture_events(hass, EVENT_DETECTION)
    mock_birdnet.emit(source="Deck", confidence=0.5)
    high = mock_birdnet.emit(source="Deck", confidence=0.95)
    await _wait_until(lambda: detections)
    await hass.async_block_till_done()
    assert [e.data["detection_id"] for e in detections] == [high.id]
    assert await hass.config_entries.async_unload(mock_config_entry.entry_id)


async def test_pending_is_forwarded(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    seen: list[tuple] = []
    async_dispatcher_connect(
        hass,
        SIGNAL_PENDING.format(init_integration.entry_id),
        lambda: seen.append(tuple(_coordinator(init_integration).pending)),
    )
    mock_birdnet.emit(source="Deck")
    await _wait_until(lambda: len(seen) >= 2)
    assert seen[0]
    assert seen[0][0].source_id == "rtsp_e0f5dcab"
    assert seen[-1] == ()


async def test_stream_reconnect_backfills(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    await _wait_until(lambda: coordinator.stream_connected)
    mock_birdnet.disconnect_streams()
    await _wait_until(lambda: coordinator.detection_stream.reconnects == 1)
    assert coordinator.stream_connected
    assert coordinator._backfill_due


# --- audio levels ----------------------------------------------------------------


@pytest.mark.parametrize("mock_birdnet", [{"sound_card": True}], indirect=True)
async def test_audio_levels_flush_peak_and_clipping(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    await mock_birdnet.wait_for_clients("audio")
    await _wait_until(lambda: coordinator.audio_stream_connected)

    mock_birdnet.emit_levels({"Deck": 40, "Garden Mic": 100})
    mock_birdnet.emit_levels({"Deck": 70, "Garden Mic": 10})
    mock_birdnet.emit_levels({"Deck": 20})
    await _wait_until(lambda: "deck" in coordinator._entity_windows)
    await asyncio.sleep(0.05)

    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=11))
    await hass.async_block_till_done()
    assert coordinator.audio_levels["deck"].level == 70
    assert not coordinator.audio_levels["deck"].clipping
    assert coordinator.audio_levels["garden_mic"].clipping
    assert hass.states.get("sensor.deck_sound_level").state == "70"
    assert hass.states.get("binary_sensor.garden_mic_audio_clipping").state == "on"


async def test_live_levels_run_only_while_subscribed(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    await mock_birdnet.wait_for_clients("audio")
    await _wait_until(lambda: coordinator.audio_stream_connected)
    assert coordinator._unsub_live is None

    received: list[dict] = []
    unsubscribe = coordinator.async_subscribe_live_levels(received.append)
    mock_birdnet.emit_levels({"Front Yard": 55})
    await _wait_until(lambda: "front_yard" in coordinator._live_windows)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=1))
    await hass.async_block_till_done()
    assert received
    assert received[-1]["front_yard"].level == 55

    unsubscribe()
    assert coordinator._unsub_live is None


# --- access ----------------------------------------------------------------------


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_expired_session_is_noticed_and_renewed(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    """With privateMode off an expired session silently gives guest data."""
    coordinator = _coordinator(init_integration)
    access = coordinator.client.access
    detections = async_capture_events(hass, EVENT_DETECTION)

    mock_birdnet.expire_sessions()
    mock_birdnet.disconnect_streams()
    await _wait_until(lambda: coordinator.detection_stream.reconnects >= 1)
    await mock_birdnet.wait_for_clients("detections")

    # This detection arrives without a source name: the session is gone.
    mock_birdnet.emit(source="Deck")
    await _wait_until(lambda: detections)
    assert detections[0].data["source_key"] == "deck"  # still resolved by id
    await _wait_until(lambda: coordinator.client.access is not access)
    assert coordinator.client.access.mode is AccessMode.PASSWORD
    assert mock_birdnet.state.sessions

    # The streams were reopened with the new session: names are back.
    await _wait_until(lambda: any(s.authed for s in mock_birdnet.state.subscribers))
    await _wait_until(lambda: coordinator.stream_connected)
    sent = mock_birdnet.emit(source="Front Yard")
    await _wait_until(lambda: detections[-1].data["detection_id"] == sent.id)
    assert coordinator.latest.source.display_name == "Front Yard"


async def test_mode_change_reloads_the_entry(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    """open -> guest when the server turns security on and no password is set."""
    coordinator = _coordinator(init_integration)
    mock_birdnet.set_mode("guest")
    coordinator._slow_due = True
    await coordinator.async_refresh()
    await hass.async_block_till_done()
    assert init_integration.state is ConfigEntryState.LOADED
    assert _coordinator(init_integration) is not coordinator
    assert _coordinator(init_integration).client.access.mode is AccessMode.GUEST


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_guest_reprobe_reloads_when_access_opens(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    coordinator = _coordinator(init_integration)
    assert coordinator.data.source_counts_today == {}
    assert (
        coordinator.registry.resolve(SourceInfo("rtsp_e0f5dcab", None, None, None))
        is None
    )
    mock_birdnet.set_mode("open")
    coordinator._slow_due = True
    await coordinator.async_refresh()
    await hass.async_block_till_done()
    assert _coordinator(init_integration).client.access.mode is AccessMode.OPEN


async def test_server_date_follows_health_offset(
    init_integration: MockConfigEntry,
) -> None:
    coordinator = _coordinator(init_integration)
    offset = coordinator._health.utc_offset
    assert offset is not None
    assert coordinator.current_server_date() == (dt_util.utcnow() + offset).date()
    assert isinstance(coordinator.data.server_date, date)
