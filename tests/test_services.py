"""Response services (architecture.md §12)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
import voluptuous as vol

from custom_components.birdnet_go.const import DOMAIN
from tests.mock_server.server import MockBirdNet

CROW = "Corvus brachyrhynchos"


async def _call(hass: HomeAssistant, service: str, **data: Any) -> dict[str, Any]:
    return await hass.services.async_call(
        DOMAIN, service, data, blocking=True, return_response=True
    )


async def _fails(hass: HomeAssistant, service: str, key: str, **data: Any) -> None:
    with pytest.raises(ServiceValidationError) as info:
        await _call(hass, service, **data)
    assert info.value.translation_key == key


def _today(entry: MockConfigEntry) -> date:
    return entry.runtime_data.coordinator.data.server_date


async def test_services_exist_without_entries(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    assert await async_setup_component(hass, DOMAIN, {})
    for name in ("get_detections", "get_daily_summary", "get_species_summary"):
        assert hass.services.has_service(DOMAIN, name)
    await _fails(hass, "get_detections", "entry_not_found")


async def test_get_detections(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    result = await _call(hass, "get_detections", limit=3)
    assert set(result) == {"detections", "total", "limit", "offset"}
    assert result["limit"] == 3
    assert result["offset"] == 0
    assert len(result["detections"]) == 3
    first = result["detections"][0]
    assert set(first) == {
        "id",
        "detected_at",
        "common_name",
        "scientific_name",
        "species_code",
        "confidence",
        "source",
        "source_key",
        "verified",
        "locked",
        "is_new_species",
        "days_since_first_seen",
    }
    assert first["source"]
    assert first["source_key"]
    assert not any("media" in key or "image" in key for key in first)

    # source by display name or key; species by common name.
    by_name = await _call(
        hass, "get_detections", source="Front Yard", species="American Crow"
    )
    assert all(d["source_key"] == "front_yard" for d in by_name["detections"])
    assert all(d["scientific_name"] == CROW for d in by_name["detections"])
    by_key = await _call(hass, "get_detections", source="front_yard")
    assert by_key["detections"]
    assert mock_birdnet.requests[-1]["query"]["source"] == "Front Yard"

    await _call(hass, "get_detections", min_confidence=0.75, offset=2)
    query = mock_birdnet.requests[-1]["query"]
    assert query["confidence"] == ">=75"
    assert query["offset"] == "2"


async def test_get_detections_errors(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    await _fails(hass, "get_detections", "unknown_source", source="Nowhere")
    await _fails(
        hass,
        "get_detections",
        "invalid_date_range",
        start_date="2026-01-05",
        end_date="2026-01-01",
    )
    await _fails(hass, "get_detections", "invalid_date_range", start_date="2026-01-05")
    await _fails(hass, "get_detections", "entry_not_found", config_entry_id="nope")
    with pytest.raises(vol.Invalid):
        await _call(hass, "get_detections", limit=101)

    await mock_birdnet.stop()
    with pytest.raises(HomeAssistantError) as info:
        await _call(hass, "get_detections")
    assert info.value.translation_key == "server_unavailable"


@pytest.mark.parametrize("mock_birdnet", ["guest"], indirect=True)
async def test_get_detections_guest(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    await _fails(hass, "get_detections", "source_not_supported", source="front_yard")
    result = await _call(hass, "get_detections")
    assert all(d["source"] is None for d in result["detections"])


async def test_entry_selection(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    other = MockConfigEntry(domain=DOMAIN, title="Cabin", data={}, version=2)
    other.add_to_hass(hass)
    await _fails(
        hass, "get_daily_summary", "entry_not_loaded", config_entry_id=other.entry_id
    )
    # Exactly one loaded entry: it is used.
    await _call(hass, "get_daily_summary")
    await _call(hass, "get_daily_summary", config_entry_id=init_integration.entry_id)

    other.mock_state(hass, ConfigEntryState.LOADED)
    await _fails(hass, "get_daily_summary", "entry_required")


async def test_get_daily_summary_today(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    data = init_integration.runtime_data.coordinator.data
    result = await _call(hass, "get_daily_summary")
    assert set(result) == {
        "date",
        "detections",
        "species_count",
        "hourly_counts",
        "sunrise",
        "sunset",
        "species",
    }
    assert result["date"] == data.server_date.isoformat()
    assert result["detections"] == data.detections_today
    assert result["species_count"] == data.species_today_count
    assert result["hourly_counts"] == list(data.hourly_today)
    assert len(result["sunrise"]) == 5
    assert result["sunrise"][2] == ":"
    row = result["species"][0]
    assert set(row) == {
        "common_name",
        "scientific_name",
        "species_code",
        "count",
        "max_confidence",
        "first_heard",
        "last_heard",
        "hourly_counts",
        "is_new",
    }
    assert row["first_heard"].startswith(result["date"])


async def test_get_daily_summary_past_date(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    past = _today(init_integration) - timedelta(days=3)
    result = await _call(hass, "get_daily_summary", date=past.isoformat())
    assert result["date"] == past.isoformat()
    assert result["detections"] == sum(r["count"] for r in result["species"])
    assert result["detections"] > 0
    assert any(
        r["path"].endswith("/species/daily") and r["query"].get("date") == str(past)
        for r in mock_birdnet.requests
    )


async def test_get_species_summary(
    hass: HomeAssistant, init_integration: MockConfigEntry, mock_birdnet: MockBirdNet
) -> None:
    data = init_integration.runtime_data.coordinator.data
    everything = await _call(hass, "get_species_summary")
    assert everything["start_date"] is None
    assert everything["end_date"] is None
    assert everything["species_count"] == len([s for s in data.species_all if s.count])
    counts = [s["count"] for s in everything["species"]]
    assert counts == sorted(counts, reverse=True)
    assert set(everything["species"][0]) == {
        "common_name",
        "scientific_name",
        "species_code",
        "count",
        "avg_confidence",
        "max_confidence",
        "first_heard",
        "last_heard",
    }

    today = _today(init_integration)
    start = today - timedelta(days=6)
    week = await _call(
        hass,
        "get_species_summary",
        start_date=start.isoformat(),
        end_date=today.isoformat(),
        limit=2,
    )
    assert week["start_date"] == start.isoformat()
    assert len(week["species"]) == 2
    assert week["species_count"] >= 2
    assert week["detections"] >= sum(s["count"] for s in week["species"])
    assert mock_birdnet.requests[-1]["query"] == {
        "start_date": start.isoformat(),
        "end_date": today.isoformat(),
    }

    await _fails(
        hass, "get_species_summary", "invalid_date_range", end_date=today.isoformat()
    )
