"""Repair issues are created and cleared at the right moments (§13)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from unittest.mock import patch

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.api import (
    BirdNetGoAuthError,
    BirdNetGoAuthUnsupportedError,
    BirdNetGoClient,
)
from custom_components.birdnet_go.const import CONF_PASSWORD, DOMAIN
from custom_components.birdnet_go.repairs import async_update_issues, issue_id
from tests.mock_server.server import MockBirdNet


@pytest.fixture(autouse=True)
def no_reauth_flow() -> Iterator[None]:
    """Auth failures also start reauth, which is the config flow's business."""
    with patch.object(ConfigEntry, "async_start_reauth"):
        yield


def _issue(
    hass: HomeAssistant, entry: MockConfigEntry, issue: str
) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, issue_id(issue, entry.entry_id))


def _issues(hass: HomeAssistant) -> set[str]:
    return {key[1] for key in ir.async_get(hass).issues if key[0] == DOMAIN}


@contextmanager
def _server_version(version: str | None) -> Iterator[None]:
    """Make the server report ``version`` in its health payload."""
    real = BirdNetGoClient.health

    async def health(client: BirdNetGoClient):
        return replace(await real(client), version=version)

    with patch.object(BirdNetGoClient, "health", health):
        yield


@contextmanager
def _oauth_only() -> Iterator[None]:
    """Make the server offer no password sign-in."""
    real = BirdNetGoClient.async_probe

    async def probe(client: BirdNetGoClient):
        return replace(
            await real(client), access_allowed=False, basic_auth_enabled=False
        )

    with patch.object(BirdNetGoClient, "async_probe", probe):
        yield


async def _setup(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()


async def _refresh_health(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    coordinator = entry.runtime_data.coordinator
    coordinator.tier_runs.health = None  # otherwise polled once a minute
    await coordinator.async_refresh()
    await hass.async_block_till_done()


async def test_healthy_entry_has_no_issues(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    assert _issues(hass) == set()


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_guest_mode_created_then_cleared(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,
) -> None:
    entry = mock_config_entry
    entry.add_to_hass(hass)
    data = {k: v for k, v in entry.data.items() if k != CONF_PASSWORD}
    hass.config_entries.async_update_entry(entry, data=data)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    issue = _issue(hass, entry, "guest_mode")
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.WARNING
    assert not issue.is_fixable
    assert not issue.is_persistent
    assert issue.translation_key == "guest_mode"
    assert issue.translation_placeholders == {"title": "BirdNET-Go"}

    # What Reconfigure does: store the password and reload.
    hass.config_entries.async_update_entry(
        entry, data={**data, CONF_PASSWORD: mock_birdnet.password}
    )
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert _issues(hass) == set()


@pytest.mark.parametrize(
    ("version", "expected"),
    [
        ("20250101", True),
        ("20260715", True),
        ("20260716", False),
        ("20270101", False),
        ("v0.6.0", False),
        ("Development Build", False),
        (None, False),
    ],
)
async def test_unsupported_version_at_setup(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    version: str | None,
    expected: bool,
) -> None:
    with _server_version(version):
        await _setup(hass, mock_config_entry)
    issue = _issue(hass, mock_config_entry, "unsupported_version")
    assert (issue is not None) is expected
    if issue:
        assert issue.severity is ir.IssueSeverity.WARNING
        assert issue.translation_placeholders == {
            "title": "BirdNET-Go",
            "version": version,
            "min_version": "20260716",
        }


async def test_unsupported_version_follows_the_server(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    entry = init_integration
    with _server_version("20250101"):
        await _refresh_health(hass, entry)
    assert _issue(hass, entry, "unsupported_version")

    await _refresh_health(hass, entry)
    assert _issue(hass, entry, "unsupported_version") is None


@pytest.mark.parametrize("mock_birdnet", ["password"], indirect=True)
async def test_auth_unsupported_at_setup(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    entry = mock_config_entry
    with _oauth_only():
        await _setup(hass, entry)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    issue = _issue(hass, entry, "auth_unsupported")
    assert issue is not None
    assert issue.severity is ir.IssueSeverity.ERROR
    assert issue.translation_placeholders == {"title": "BirdNET-Go"}

    # Password sign-in enabled again: the entry sets up and the issue goes.
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert _issues(hass) == set()


async def test_auth_unsupported_on_reconnect(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    entry = init_integration
    coordinator = entry.runtime_data.coordinator
    with patch.object(
        BirdNetGoClient,
        "species_daily",
        side_effect=BirdNetGoAuthUnsupportedError("oauth only"),
    ):
        await coordinator.async_refresh()
        await hass.async_block_till_done()
    assert _issue(hass, entry, "auth_unsupported")

    await coordinator.async_refresh()
    await hass.async_block_till_done()
    assert _issue(hass, entry, "auth_unsupported") is None


async def test_wrong_password_is_not_an_issue(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    """Home Assistant's reauthentication prompt covers it."""
    with patch.object(
        BirdNetGoClient, "species_daily", side_effect=BirdNetGoAuthError("rejected")
    ):
        await init_integration.runtime_data.coordinator.async_refresh()
        await hass.async_block_till_done()
    assert _issues(hass) == set()


async def test_repeated_updates_subscribe_once(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    coordinator = init_integration.runtime_data.coordinator
    before = len(coordinator._listeners)
    async_update_issues(hass, init_integration)
    assert len(coordinator._listeners) == before


async def test_issues_deleted_with_the_entry(
    hass: HomeAssistant, mock_config_entry: MockConfigEntry
) -> None:
    with _server_version("20250101"):
        await _setup(hass, mock_config_entry)
    assert _issues(hass)

    assert await hass.config_entries.async_remove(mock_config_entry.entry_id)
    await hass.async_block_till_done()
    assert _issues(hass) == set()
