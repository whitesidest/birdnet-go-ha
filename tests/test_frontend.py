"""Tests for serving and registering the card bundle (architecture.md §15.4)."""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go import frontend
from custom_components.birdnet_go.const import (
    CONF_REGISTER_CARDS,
    DOMAIN,
    FRONTEND_BUNDLE,
    FRONTEND_URL_BASE,
)

BUNDLE = b"console.info('BirdNET-Go cards');\n"
DIGEST = hashlib.sha256(BUNDLE).hexdigest()[:8]
URL = f"{FRONTEND_URL_BASE}/{FRONTEND_BUNDLE}?v={DIGEST}"


@pytest.fixture
def www(tmp_path: Path) -> Path:
    """An empty www directory in place of the integration's own."""
    with patch.object(frontend, "WWW_DIR", tmp_path):
        yield tmp_path


@pytest.fixture
def bundle(www: Path) -> Path:
    path = www / FRONTEND_BUNDLE
    path.write_bytes(BUNDLE)
    return path


@pytest.fixture
def fe(hass: HomeAssistant):
    """A loaded frontend with a fake HTTP server and recorded js urls."""
    hass.config.components.add("frontend")
    hass.http = MagicMock()
    hass.http.async_register_static_paths = AsyncMock()
    with (
        patch.object(frontend, "add_extra_js_url") as add,
        patch.object(frontend, "remove_extra_js_url") as remove,
    ):
        yield MagicMock(add=add, remove=remove, http=hass.http)


def _entry(hass: HomeAssistant, **options) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, options=options)
    entry.add_to_hass(hass)
    return entry


async def test_registers_once_with_hashed_url(
    hass: HomeAssistant, fe, bundle: Path
) -> None:
    first, second = _entry(hass), _entry(hass)

    await frontend.async_register(hass, first)
    await frontend.async_register(hass, second)
    await frontend.async_register(hass, first)

    fe.add.assert_called_once_with(hass, URL)
    fe.http.async_register_static_paths.assert_awaited_once()
    (config,) = fe.http.async_register_static_paths.await_args.args[0]
    assert config.url_path == FRONTEND_URL_BASE
    assert config.path == str(bundle.parent)

    frontend.async_unregister(hass, first)
    fe.remove.assert_not_called()
    frontend.async_unregister(hass, second)
    fe.remove.assert_called_once_with(hass, URL)
    frontend.async_unregister(hass, second)
    fe.remove.assert_called_once()


async def test_reregisters_with_new_hash_after_rebuild(
    hass: HomeAssistant, fe, bundle: Path
) -> None:
    entry = _entry(hass)
    await frontend.async_register(hass, entry)
    frontend.async_unregister(hass, entry)

    await hass.async_add_executor_job(bundle.write_bytes, BUNDLE + b"// rebuilt\n")
    await frontend.async_register(hass, entry)

    assert fe.add.call_count == 2
    new_url = fe.add.call_args.args[1]
    assert new_url != URL
    assert new_url.startswith(f"{FRONTEND_URL_BASE}/{FRONTEND_BUNDLE}?v=")
    # The static path is registered only once per run.
    fe.http.async_register_static_paths.assert_awaited_once()


async def test_missing_bundle_warns_once(
    hass: HomeAssistant, fe, www: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING)
    first, second = _entry(hass), _entry(hass)

    await frontend.async_register(hass, first)
    await frontend.async_register(hass, second)
    frontend.async_unregister(hass, first)

    warnings = [r for r in caplog.records if "card bundle was not found" in r.message]
    assert len(warnings) == 1
    assert str(www / FRONTEND_BUNDLE) in warnings[0].getMessage()
    fe.add.assert_not_called()
    fe.http.async_register_static_paths.assert_not_awaited()
    fe.remove.assert_not_called()


async def test_register_cards_off(hass: HomeAssistant, fe, bundle: Path) -> None:
    entry = _entry(hass, **{CONF_REGISTER_CARDS: False})
    await frontend.async_register(hass, entry)
    frontend.async_unregister(hass, entry)
    fe.add.assert_not_called()
    fe.remove.assert_not_called()


async def test_frontend_not_loaded(hass: HomeAssistant, bundle: Path) -> None:
    assert "frontend" not in hass.config.components
    entry = _entry(hass)
    with patch.object(frontend, "add_extra_js_url") as add:
        await frontend.async_register(hass, entry)
        frontend.async_unregister(hass, entry)
    add.assert_not_called()
