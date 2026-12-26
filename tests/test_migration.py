"""Tests for the config entry migration v1 -> v2 (architecture.md §8.2)."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import SOURCE_REAUTH, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.const import (
    CONF_MIN_CONFIDENCE,
    CONF_PASSWORD,
    CONF_URL,
    CONF_VERIFY_SSL,
    DOMAIN,
)
from custom_components.birdnet_go.migration import async_migrate_entry
from tests.conftest import find_device
from tests.mock_server.server import MockBirdNet

V1_DATA = {
    "host": "Birdnet.Example",
    "port": 8080,
    "ssl": False,
    "verify_ssl": True,
    "token": "secret-token",
}


def _v1_entry(
    hass: HomeAssistant,
    data: dict[str, Any] | None = None,
    options: dict[str, Any] | None = None,
    title: str = "BirdNET-Go (birdnet-host)",
    version: int = 1,
) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain=DOMAIN,
        title=title,
        version=version,
        unique_id="Birdnet.Example:8080",
        data=V1_DATA if data is None else data,
        options=options or {},
    )
    entry.add_to_hass(hass)
    return entry


async def test_migrate_v1(hass: HomeAssistant) -> None:
    entry = _v1_entry(hass, options={"audio_level_interval": 30})
    registry = er.async_get(hass)
    uptime = registry.async_get_or_create(
        "sensor", DOMAIN, f"{entry.entry_id}_uptime", config_entry=entry
    )
    kept = registry.async_get_or_create(
        "sensor", DOMAIN, f"{entry.entry_id}_species_today", config_entry=entry
    )

    assert await async_migrate_entry(hass, entry)

    assert entry.version == 2
    assert entry.minor_version == 1
    assert entry.data == {
        CONF_URL: "http://birdnet.example:8080",
        CONF_VERIFY_SSL: True,
    }
    assert "token" not in entry.data
    assert entry.options == {"audio_level_interval": 30}
    assert entry.unique_id == "birdnet.example:8080"
    assert entry.title == "BirdNET-Go"
    assert registry.async_get(uptime.entity_id) is None
    assert registry.async_get(kept.entity_id) is not None


@pytest.mark.parametrize(
    ("data", "url", "verify_ssl"),
    [
        (
            {"host": "192.0.2.7", "port": 8443, "ssl": True, "verify_ssl": False},
            "https://192.0.2.7:8443",
            False,
        ),
        ({"host": "2001:db8::7", "port": 8080}, "http://[2001:db8::7]:8080", True),
        ({"host": " birdnet.example "}, "http://birdnet.example:8080", True),
        # Unusable host: kept as v0.2.0 built it, so setup fails visibly.
        ({"host": "bad host", "port": 8080}, "http://bad host:8080", True),
    ],
)
async def test_migrate_v1_urls(
    hass: HomeAssistant, data: dict[str, Any], url: str, verify_ssl: bool
) -> None:
    entry = _v1_entry(hass, data=data)
    assert await async_migrate_entry(hass, entry)
    assert entry.data == {CONF_URL: url, CONF_VERIFY_SSL: verify_ssl}


async def test_migrate_min_confidence(hass: HomeAssistant) -> None:
    """``min_confidence`` moves from data to options."""
    entry = _v1_entry(hass, data={**V1_DATA, CONF_MIN_CONFIDENCE: 0.6})
    assert await async_migrate_entry(hass, entry)
    assert CONF_MIN_CONFIDENCE not in entry.data
    assert entry.options == {CONF_MIN_CONFIDENCE: 0.6}


async def test_migrate_min_confidence_options_win(hass: HomeAssistant) -> None:
    entry = _v1_entry(
        hass,
        data={**V1_DATA, CONF_MIN_CONFIDENCE: 0.6},
        options={CONF_MIN_CONFIDENCE: 0.8},
    )
    assert await async_migrate_entry(hass, entry)
    assert entry.options == {CONF_MIN_CONFIDENCE: 0.8}


async def test_migrate_keeps_title_with_several_entries(hass: HomeAssistant) -> None:
    MockConfigEntry(domain=DOMAIN, unique_id="other:8080", version=2).add_to_hass(hass)
    entry = _v1_entry(hass)
    assert await async_migrate_entry(hass, entry)
    assert entry.title == "BirdNET-Go (birdnet-host)"


async def test_migrate_current_version(hass: HomeAssistant) -> None:
    data = {CONF_URL: "http://birdnet.example:8080", CONF_VERIFY_SSL: True}
    entry = _v1_entry(hass, data=data, version=2)
    assert await async_migrate_entry(hass, entry)
    assert entry.data == data
    assert entry.title == "BirdNET-Go (birdnet-host)"


async def test_migrate_future_version(hass: HomeAssistant) -> None:
    entry = _v1_entry(hass, version=3)
    assert not await async_migrate_entry(hass, entry)
    assert entry.version == 3


# --- migration through setup ---------------------------------------------------


def _v020_entry(hass: HomeAssistant, server: MockBirdNet) -> MockConfigEntry:
    """A config entry exactly as v0.2.0 stored it."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="BirdNET-Go (birdnet-mock)",
        version=1,
        unique_id=f"{server.host}:{server.port}",
        data={
            "host": server.host,
            "port": server.port,
            "ssl": False,
            "verify_ssl": True,
            "token": "stale-bearer-token",
            CONF_MIN_CONFIDENCE: 0.5,
        },
        options={"audio_level_interval": 0},
    )
    entry.add_to_hass(hass)
    return entry


async def test_v020_entry_migrates_and_sets_up(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = _v020_entry(hass, mock_birdnet)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.state is ConfigEntryState.LOADED
    assert entry.version == 2
    assert entry.minor_version == 1
    assert entry.data == {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}
    assert entry.options == {"audio_level_interval": 0, CONF_MIN_CONFIDENCE: 0.5}
    assert entry.unique_id == f"{mock_birdnet.host}:{mock_birdnet.port}"
    assert entry.title == "BirdNET-Go"
    assert entry.runtime_data.coordinator.min_confidence == 0.5
    hub = find_device(hass, entry.entry_id, entry.entry_id)
    assert hub is not None
    assert hub.name == "BirdNET-Go"
    # The dropped token is never sent.
    assert mock_birdnet.requests
    for request in mock_birdnet.requests:
        assert "Authorization" not in request["headers"]

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


@pytest.mark.parametrize("mock_birdnet", ["private"], indirect=True)
async def test_v020_entry_on_private_server_asks_for_password(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    """The token is gone, so a server that needs sign-in starts reauth."""
    entry = _v020_entry(hass, mock_birdnet)

    assert not await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert entry.version == 2
    assert entry.state is ConfigEntryState.SETUP_ERROR
    (flow,) = hass.config_entries.flow.async_progress_by_handler(DOMAIN)
    assert flow["context"]["source"] == SOURCE_REAUTH
    assert flow["step_id"] == "reauth_confirm"

    result = await hass.config_entries.flow.async_configure(
        flow["flow_id"], {CONF_PASSWORD: mock_birdnet.password}
    )
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reauth_successful"
    assert entry.state is ConfigEntryState.LOADED
    assert entry.data[CONF_PASSWORD] == mock_birdnet.password

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()


async def test_future_entry_does_not_set_up(hass: HomeAssistant) -> None:
    entry = _v1_entry(hass, version=3)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.MIGRATION_ERROR


@pytest.mark.parametrize(
    ("unique_id", "taken", "expected"),
    [
        (None, False, "birdnet.example:8080"),
        ("Birdnet.Example:8080", True, "Birdnet.Example:8080"),
        (None, True, None),
    ],
)
async def test_migrate_unique_id(
    hass: HomeAssistant, unique_id: str | None, taken: bool, expected: str | None
) -> None:
    """The id takes today's form, but never one another entry already has."""
    if taken:
        MockConfigEntry(
            domain=DOMAIN, unique_id="birdnet.example:8080", version=2
        ).add_to_hass(hass)
    entry = MockConfigEntry(domain=DOMAIN, version=1, unique_id=unique_id, data=V1_DATA)
    entry.add_to_hass(hass)
    assert await async_migrate_entry(hass, entry)
    assert entry.unique_id == expected
