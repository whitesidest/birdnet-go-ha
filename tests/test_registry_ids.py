"""A v0.2.0 install keeps every entity id and unique id (§9.1, principle 6)."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.birdnet_go.const import DOMAIN
from tests.mock_server.server import MockBirdNet

# (platform, unique id suffix, entity id) of a v0.2.0 install with the default
# options, as v0.2.0 registered them (names, not translation keys).
HUB = [
    ("sensor", "species_today", "sensor.birdnet_go_species_today"),
    ("sensor", "species_week", "sensor.birdnet_go_species_this_week"),
    ("sensor", "species_total", "sensor.birdnet_go_species_all_time"),
    ("sensor", "detections_today", "sensor.birdnet_go_detections_today"),
    ("sensor", "new_species_today", "sensor.birdnet_go_new_species_today"),
    ("sensor", "cpu_usage", "sensor.birdnet_go_cpu_usage"),
    ("sensor", "memory_usage", "sensor.birdnet_go_memory_usage"),
    ("sensor", "disk_free", "sensor.birdnet_go_disk_free"),
    ("sensor", "uptime", "sensor.birdnet_go_uptime"),
    ("sensor", "version", "sensor.birdnet_go_version"),
    ("sensor", "database_status", "sensor.birdnet_go_database_status"),
    ("sensor", "last_detection", "sensor.birdnet_go_last_detection"),
    ("binary_sensor", "online", "binary_sensor.birdnet_go_online"),
    ("binary_sensor", "stream_connected", "binary_sensor.birdnet_go_detection_stream"),
]
SOURCE = [
    ("sensor", "last_species", "last_species"),
    ("sensor", "last_confidence", "last_confidence"),
    ("sensor", "last_heard", "last_heard"),
    ("sensor", "sound_level", "sound_level"),
    ("binary_sensor", "recently_active", "recently_active"),
    ("binary_sensor", "audio_clipping", "audio_clipping"),
]
SOURCES = {"deck": "Deck", "front_yard": "Front Yard", "guest_gate": "Guest Gate"}

# Registered by v1.0 on top of the v0.2.0 set (architecture.md §9.2, §9.3).
NEW_HUB = ("top_species_today", "last_new_species", "disk_used", "started")
NEW_SOURCE = ("detections_today",)


async def test_v020_unique_ids_and_entity_ids_survive(
    hass: HomeAssistant, mock_birdnet: MockBirdNet
) -> None:
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="BirdNET-Go (127.0.0.1)",
        data={"host": mock_birdnet.host, "port": mock_birdnet.port, "verify_ssl": True},
        unique_id=f"{mock_birdnet.host}:{mock_birdnet.port}",
        version=1,
    )
    entry.add_to_hass(hass)

    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    hub = devices.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, entry.entry_id)},
        manufacturer="BirdNET-Go",
        name="BirdNET-Go",
    )
    expected: dict[tuple[str, str], str] = {}
    for platform, key, entity_id in HUB:
        unique_id = f"{entry.entry_id}_{key}"
        entities.async_get_or_create(
            platform,
            DOMAIN,
            unique_id,
            suggested_object_id=entity_id.split(".", 1)[1],
            config_entry=entry,
            device_id=hub.id,
        )
        expected[(platform, unique_id)] = entity_id
    for source_key, name in SOURCES.items():
        device = devices.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(DOMAIN, f"{entry.entry_id}_{source_key}")},
            manufacturer="BirdNET-Go",
            model="Audio Source",
            name=name,
        )
        devices.async_update_device(device.id, via_device_id=hub.id)
        for platform, key, suffix in SOURCE:
            unique_id = f"{entry.entry_id}_{source_key}_{key}"
            entity_id = f"{platform}.{source_key}_{suffix}"
            entities.async_get_or_create(
                platform,
                DOMAIN,
                unique_id,
                suggested_object_id=entity_id.split(".", 1)[1],
                config_entry=entry,
                device_id=device.id,
            )
            expected[(platform, unique_id)] = entity_id
    before = {
        (e.domain, e.unique_id): e.entity_id
        for e in er.async_entries_for_config_entry(entities, entry.entry_id)
    }
    assert before == expected

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED

    after = {
        (e.domain, e.unique_id): e.entity_id
        for e in er.async_entries_for_config_entry(entities, entry.entry_id)
    }
    # `started` replaces `uptime`; the v1 -> v2 migration removes it (§8.2).
    uptime = ("sensor", f"{entry.entry_id}_uptime")
    expected.pop(uptime)
    assert uptime not in after
    for key, entity_id in expected.items():
        assert after.get(key) == entity_id, key
        # Bound to a live entity, not an orphaned registry row.
        assert hass.states.get(entity_id) is not None, entity_id
        assert not hass.states.get(entity_id).attributes.get("restored"), entity_id
    # No duplicates: only the v1.0 sensors are new. v0.2.0 had no event or
    # image platform, so those rows are all new and are not compared here.
    new_ids = {f"{entry.entry_id}_{key}" for key in NEW_HUB} | {
        f"{entry.entry_id}_{source}_{key}" for source in SOURCES for key in NEW_SOURCE
    }
    added = {k for k in set(after) - set(expected) if k[0] not in ("event", "image")}
    assert added == {("sensor", uid) for uid in new_ids}

    # Source keys came from the v0.2.0 devices and kept their devices.
    registry = entry.runtime_data.sources
    assert set(registry.keys) == set(SOURCES)
    source_devices = {
        ident
        for device in dr.async_entries_for_config_entry(devices, entry.entry_id)
        for _, ident in device.identifiers
    }
    assert source_devices == {entry.entry_id} | {
        f"{entry.entry_id}_{key}" for key in SOURCES
    }

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
