"""Image entities: the latest species photo and spectrogram (§9.4)."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator

from custom_components.birdnet_go.const import DOMAIN
from tests.mock_server import media
from tests.mock_server.server import MockBirdNet

PHOTO = "image.birdnet_go_last_detection"


type Fetch = Callable[[str], Awaitable[tuple[int, str, bytes]]]


@pytest.fixture
async def fetch(hass: HomeAssistant, hass_client: ClientSessionGenerator) -> Fetch:
    """Get an image the way a browser does, through ``/api/image_proxy``."""
    assert await async_setup_component(hass, "http", {})
    client = await hass_client()

    async def get(entity_id: str) -> tuple[int, str, bytes]:
        url = hass.states.get(entity_id).attributes["entity_picture"]
        response = await client.get(url)
        return response.status, response.content_type, await response.read()

    return get


async def _wait_until(hass: HomeAssistant, predicate: Callable[[], bool]) -> None:
    async with asyncio.timeout(5):
        while not predicate():  # noqa: ASYNC110
            await asyncio.sleep(0.01)
    await hass.async_block_till_done()


async def _emit(hass: HomeAssistant, mock: MockBirdNet, **kwargs: object):
    detection = mock.emit(**kwargs)
    stamp = detection.when.replace(microsecond=0)
    await _wait_until(hass, lambda: _stamp(hass, PHOTO) == stamp.isoformat())
    return detection


def _stamp(hass: HomeAssistant, entity_id: str) -> str:
    # SSE timestamps keep microseconds, the date and time fields do not.
    return hass.states.get(entity_id).state


def _downloads(mock: MockBirdNet, part: str) -> int:
    return sum(part in request["path"] for request in mock.requests)


def _entity_id(hass: HomeAssistant, unique_id: str) -> str | None:
    return er.async_get(hass).async_get_entity_id("image", DOMAIN, unique_id)


async def test_backfilled_latest_is_served(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    latest = init_integration.runtime_data.coordinator.latest
    assert hass.states.get(PHOTO).state == latest.detected_at.isoformat()

    image = await fetch(PHOTO)
    assert image == (200, "image/png", media.png(latest.scientific_name))


async def test_new_detection_updates_and_caches(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    source = mock_birdnet.state.sources[0]
    key = init_integration.runtime_data.sources.resolve_name(source.name).key
    per_source = _entity_id(
        hass, f"{init_integration.entry_id}_{key}_last_detection_image"
    )

    detection = await _emit(
        hass, mock_birdnet, new_species=True, source=source.registry_id
    )
    expected = media.png(detection.scientific_name)

    assert (await fetch(PHOTO))[2] == expected
    assert (await fetch(per_source))[2] == expected
    fetched = _downloads(mock_birdnet, "/media/image/")
    await fetch(PHOTO)
    assert _downloads(mock_birdnet, "/media/image/") == fetched


async def test_failed_or_oversized_fetch_keeps_the_previous_image(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    previous = (await fetch(PHOTO))[2]

    detection = await _emit(hass, mock_birdnet, new_species=True)
    with patch("custom_components.birdnet_go.image.MEDIA_CACHE_ITEM_BYTES", 10):
        assert (await fetch(PHOTO))[2] == previous
    with patch.object(mock_birdnet.state, "find_species", return_value=None):
        assert (await fetch(PHOTO))[2] == previous

    assert (await fetch(PHOTO))[2] == media.png(detection.scientific_name)


async def test_no_image_at_all_is_an_error(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    with patch.object(mock_birdnet.state, "find_species", return_value=None):
        assert (await fetch(PHOTO))[0] == 500


async def test_spectrogram_is_disabled_by_default(
    hass: HomeAssistant, init_integration: MockConfigEntry
) -> None:
    registry = er.async_get(hass)
    entity_id = _entity_id(hass, f"{init_integration.entry_id}_last_spectrogram")
    assert registry.async_get(entity_id).disabled_by is not None


async def test_spectrogram_serves_bytes(
    hass: HomeAssistant,
    mock_config_entry: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    mock_config_entry.add_to_hass(hass)
    # Enabled by the user before this setup.
    entity_id = (
        er.async_get(hass)
        .async_get_or_create(
            "image",
            DOMAIN,
            f"{mock_config_entry.entry_id}_last_spectrogram",
            config_entry=mock_config_entry,
        )
        .entity_id
    )
    assert await hass.config_entries.async_setup(mock_config_entry.entry_id)
    await mock_birdnet.wait_for_clients("detections")

    detection = await _emit(hass, mock_birdnet)

    expected = media.png(f"spectrogram-{detection.id}", 256, 128)
    assert (await fetch(entity_id))[2] == expected


async def test_new_source_gets_images(
    hass: HomeAssistant,
    init_integration: MockConfigEntry,
    mock_birdnet: MockBirdNet,
    fetch: Fetch,
) -> None:
    source = mock_birdnet.state.sources[0]
    source.registry_id, source.name = "rtsp_0000beef", "Far Meadow"

    detection = await _emit(hass, mock_birdnet, source=source.registry_id)

    entity_id = _entity_id(
        hass, f"{init_integration.entry_id}_far_meadow_last_detection_image"
    )
    assert (await fetch(entity_id))[2] == media.png(detection.scientific_name)
