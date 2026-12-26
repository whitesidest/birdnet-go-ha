"""Shared fixtures for the BirdNET-Go integration tests."""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import patch

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.const import (
    CONF_PASSWORD,
    CONF_URL,
    CONF_VERIFY_SSL,
    DOMAIN,
)
from tests.mock_server.fixture import mock_birdnet  # noqa: F401  (fixture)
from tests.mock_server.server import MockBirdNet


def find_device(hass, entry_id: str, ident: str):
    """The entry's device with identifier ``(DOMAIN, ident)``; version-neutral."""
    from homeassistant.helpers import device_registry as dr

    for device in dr.async_entries_for_config_entry(dr.async_get(hass), entry_id):
        if (DOMAIN, ident) in device.identifiers:
            return device
    return None


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Let Home Assistant load integrations from custom_components/ in tests."""


@pytest.fixture(autouse=True)
def fast_stream_backoff() -> Iterator[None]:
    """Reconnect streams within milliseconds instead of seconds."""
    with (
        patch("custom_components.birdnet_go.coordinator.STREAM_BACKOFF_MIN", 0.01),
        patch("custom_components.birdnet_go.coordinator.STREAM_BACKOFF_MAX", 0.05),
    ):
        yield


@pytest.fixture
def mock_config_entry(mock_birdnet: MockBirdNet) -> MockConfigEntry:  # noqa: F811
    """A version 2 entry pointing at the mock; with its password unless guest."""
    data: dict[str, object] = {CONF_URL: mock_birdnet.url, CONF_VERIFY_SSL: True}
    if mock_birdnet.config.mode in ("password", "private"):
        data[CONF_PASSWORD] = mock_birdnet.password
    return MockConfigEntry(
        domain=DOMAIN,
        title="BirdNET-Go",
        data=data,
        unique_id=f"{mock_birdnet.host}:{mock_birdnet.port}",
        version=2,
        minor_version=1,
    )


@pytest.fixture
async def init_integration(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,  # noqa: F811
) -> MockConfigEntry:
    """Set up ``mock_config_entry`` and return it once its streams are open."""
    mock_config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    await mock_birdnet.wait_for_clients("detections")
    return mock_config_entry
