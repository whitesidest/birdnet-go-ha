"""Source identity: one key per audio source, whatever alias a payload used.

architecture.md §6. A BirdNET-Go source is known by a registry id
(``rtsp_e0f5dcab``), a stream URL (REST detections), a display name and one or
more numeric analytics ids. ``SourceRegistry`` maps all of them to one stable
**source key**, the slug of the name the source had when first seen, which is
also what keeps the v0.2.0 unique ids.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from datetime import date, timedelta
import logging
import re
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .api import AudioLevelSample, AudioSource, SourceCount, SourceInfo
from .const import (
    CONF_EXCLUDED_SOURCES,
    DOMAIN,
    MANUFACTURER,
    SIGNAL_SOURCES,
    STALE_SOURCE_DAYS,
)

_LOGGER = logging.getLogger(__name__)

STORE_VERSION = 1
STORE_SAVE_DELAY = 10

SOURCE_MODELS = {
    "rtsp": "RTSP stream",
    "http": "HTTP stream",
    "hls": "HLS stream",
    "rtmp": "RTMP stream",
    "udp": "UDP stream",
    "audio_card": "Sound card",
}


def slugify_source(name: str) -> str:
    """The v0.2.0 key function, unchanged: it is what keeps unique ids."""
    return re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_") or "unknown"


def source_model(source_type: str) -> str:
    """Device model for a source type (§9.1)."""
    return SOURCE_MODELS.get(source_type, "Audio source")


def store_key(entry_id: str) -> str:
    return f"{DOMAIN}.{entry_id}"


def source_device_identifier(entry_id: str, key: str) -> tuple[str, str]:
    return (DOMAIN, f"{entry_id}_{key}")


@dataclass(slots=True)
class Source:
    """One audio source. Mutable; owned by the registry."""

    key: str
    name: str
    type: str = "unknown"
    registry_ids: set[str] = field(default_factory=set)
    present: bool = False
    last_seen: date | None = None
    # URL aliases are sensitive and live in memory only (§6.2, §6.4).
    urls: set[str] = field(default_factory=set, repr=False)


class SourceRegistry:
    """Maps every alias of a source to its key and keeps the keys stable."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.entry = entry
        self._store: Store[dict[str, Any]] = Store(
            hass, STORE_VERSION, store_key(entry.entry_id)
        )
        self._sources: dict[str, Source] = {}
        self._by_registry_id: dict[str, Source] = {}
        self._by_url: dict[str, Source] = {}
        self._guest = False
        self._dirty = False
        self.excluded: frozenset[str] = frozenset(
            entry.options.get(CONF_EXCLUDED_SOURCES) or ()
        )

    # --- container protocol ----------------------------------------------------

    def __iter__(self) -> Iterator[Source]:
        return iter(sorted(self._sources.values(), key=lambda s: s.key))

    def __len__(self) -> int:
        return len(self._sources)

    def __contains__(self, key: object) -> bool:
        return key in self._sources

    def get(self, key: str | None) -> Source | None:
        return self._sources.get(key) if key else None

    @property
    def keys(self) -> list[str]:
        return sorted(self._sources)

    @property
    def guest(self) -> bool:
        return self._guest

    def monitored(self) -> list[Source]:
        """Sources that get a device and entities: not excluded, not guest."""
        if self._guest:
            return []
        return [s for s in self if s.key not in self.excluded]

    def is_monitored(self, key: str) -> bool:
        return not self._guest and key in self._sources and key not in self.excluded

    # --- loading and saving ------------------------------------------------------

    async def async_load(self) -> None:
        """Read the store, or seed from the device registry (§6.4)."""
        data = await self._store.async_load()
        if data is None:
            self._seed_from_devices()
            return
        for key, raw in (data.get("sources") or {}).items():
            last_seen: date | None = None
            if isinstance(raw.get("last_seen"), str):
                try:
                    last_seen = date.fromisoformat(raw["last_seen"])
                except ValueError:
                    last_seen = None
            source = Source(
                key=key,
                name=str(raw.get("name") or key),
                type=str(raw.get("type") or "unknown"),
                registry_ids=set(raw.get("registry_ids") or ()),
                last_seen=last_seen,
            )
            self._add(source)

    def _seed_from_devices(self) -> None:
        """An entry from v0.2.0 has no store: its source devices give the keys."""
        prefix = f"{self.entry.entry_id}_"
        registry = dr.async_get(self.hass)
        today = dt_util.now().date()
        for device in dr.async_entries_for_config_entry(registry, self.entry.entry_id):
            for domain, ident in device.identifiers:
                if domain != DOMAIN or not ident.startswith(prefix):
                    continue
                key = ident.removeprefix(prefix)
                if key and key not in self._sources:
                    self._add(Source(key=key, name=device.name or key, last_seen=today))
        if self._sources:
            self._schedule_save()

    def _data_to_save(self) -> dict[str, Any]:
        self._dirty = False
        return {
            "sources": {
                s.key: {
                    "name": s.name,
                    "type": s.type,
                    "registry_ids": sorted(s.registry_ids),
                    "last_seen": s.last_seen.isoformat() if s.last_seen else None,
                }
                for s in self
            }
        }

    @callback
    def _schedule_save(self) -> None:
        self._dirty = True
        self._store.async_delay_save(self._data_to_save, STORE_SAVE_DELAY)

    async def async_flush(self) -> None:
        """Write pending changes now (on unload), cancelling the delayed save."""
        if self._dirty:
            await self._store.async_save(self._data_to_save())

    @staticmethod
    async def async_remove_store(hass: HomeAssistant, entry_id: str) -> None:
        await Store[dict[str, Any]](
            hass, STORE_VERSION, store_key(entry_id)
        ).async_remove()

    # --- mode --------------------------------------------------------------------

    @callback
    def set_guest(self, guest: bool) -> None:
        """In guest mode the registry is inert (§6.3)."""
        self._guest = guest

    # --- resolution --------------------------------------------------------------

    def resolve(self, info: SourceInfo | None) -> Source | None:
        """The source a payload's aliases point at, if known (§6.2)."""
        if info is None or self._guest:
            return None
        if info.registry_id and (found := self._by_registry_id.get(info.registry_id)):
            return found
        if info.url and (found := self._by_url.get(info.url)):
            return found
        if info.display_name:
            return self.resolve_name(info.display_name)
        return None

    def resolve_name(self, name: str) -> Source | None:
        """Rule 3: a name matches a key or the slug of a current name."""
        if self._guest:
            return None
        slug = slugify_source(name)
        if (found := self._sources.get(slug)) is not None:
            return found
        for source in self._sources.values():
            if slugify_source(source.name) == slug:
                return source
        return None

    def resolve_registry_id(self, registry_id: str, name: str | None) -> Source | None:
        """Fast path for audio-level samples: no allocation when known."""
        if self._guest:
            return None
        found = self._by_registry_id.get(registry_id)
        if found is not None or name is None:
            return found
        return self.resolve(SourceInfo(registry_id, None, name, None))

    # --- observation -------------------------------------------------------------

    @callback
    def observe_detection(self, info: SourceInfo | None) -> Source | None:
        """Bind the aliases a detection carried; create the source if named."""
        if info is None or self._guest:
            return None
        return self._observe(
            info.registry_id, info.display_name, info.type, url=info.url
        )

    @callback
    def observe_levels(self, samples: Iterable[AudioLevelSample]) -> None:
        """Sources in an audio-level frame are present (§6.5)."""
        if self._guest:
            return
        today = dt_util.now().date()
        for sample in samples:
            source = self._observe(sample.registry_id, sample.name, None)
            if source is not None:
                self._mark_present(source, today)

    @callback
    def observe_listing(self, listing: Iterable[AudioSource]) -> None:
        """A successful source listing: presence, discovery and stale cleanup."""
        if self._guest:
            return
        today = dt_util.now().date()
        listing = list(self._ordered_listing(listing))
        listed_ids = {item.registry_id for item in listing}
        seen: set[str] = set()
        for item in listing:
            source = self._observe(
                item.registry_id, item.name, item.type, listed_ids=listed_ids
            )
            if source is not None:
                seen.add(source.key)
                self._mark_present(source, today)
        for source in self._sources.values():
            if source.key not in seen and source.present:
                source.present = False
        self._remove_stale(today)

    def _ordered_listing(self, listing: Iterable[AudioSource]) -> Iterator[AudioSource]:
        """Known registry ids first, so a renamed source keeps its key."""
        items = list(listing)
        yield from (i for i in items if i.registry_id in self._by_registry_id)
        yield from (i for i in items if i.registry_id not in self._by_registry_id)

    def _observe(
        self,
        registry_id: str | None,
        name: str | None,
        source_type: str | None,
        *,
        url: str | None = None,
        listed_ids: set[str] | None = None,
    ) -> Source | None:
        changed = False
        source = self._by_registry_id.get(registry_id) if registry_id else None
        if source is None and url:
            source = self._by_url.get(url)

        if source is not None and name and name != source.name:
            # Known alias, new display name: renamed upstream. The key stays.
            source.name = name
            self._update_device(source)
            changed = True

        if source is None and name:
            candidate = self.resolve_name(name)
            if candidate is not None and registry_id and candidate.registry_ids:
                # The name matches; are its registry ids still in use?
                current = listed_ids
                if current is None:
                    current = {
                        rid
                        for s in self._sources.values()
                        if s.present
                        for rid in s.registry_ids
                    }
                if candidate.registry_ids & current and (
                    registry_id not in candidate.registry_ids
                ):
                    candidate = None  # a second source with the same name
            if candidate is None:
                source = self._create(name, source_type)
                changed = True
            else:
                source = candidate

        if source is None:
            return None

        if registry_id and registry_id not in source.registry_ids:
            source.registry_ids.add(registry_id)
            self._by_registry_id[registry_id] = source
            self._schedule_save()
        if url and url not in source.urls:
            source.urls.add(url)
            self._by_url[url] = source
        if source_type and source_type != source.type and source_type != "unknown":
            source.type = source_type
            self._update_device(source)
            self._schedule_save()
        if changed:
            self._schedule_save()
            self._notify()
        return source

    def _create(self, name: str, source_type: str | None) -> Source:
        slug = slugify_source(name)
        key, n = slug, 1
        while key in self._sources:
            n += 1
            key = f"{slug}_{n}"
        source = Source(key=key, name=name, type=source_type or "unknown")
        self._add(source)
        _LOGGER.debug("New source %s", key)
        self._update_device(source)
        return source

    def _add(self, source: Source) -> None:
        self._sources[source.key] = source
        for rid in source.registry_ids:
            self._by_registry_id[rid] = source

    def _mark_present(self, source: Source, today: date) -> None:
        source.present = True
        if source.last_seen != today:
            source.last_seen = today
            self._schedule_save()

    def _remove_stale(self, today: date) -> None:
        cutoff = today - timedelta(days=STALE_SOURCE_DAYS)
        stale = [
            s
            for s in self._sources.values()
            if not s.present and (s.last_seen is None or s.last_seen < cutoff)
        ]
        for source in stale:
            self.async_remove(source.key)

    @callback
    def async_remove(self, key: str, *, remove_device: bool = True) -> None:
        """Forget a source and, unless Home Assistant is doing it, its device."""
        source = self._sources.pop(key, None)
        if source is None:
            return
        for rid in source.registry_ids:
            self._by_registry_id.pop(rid, None)
        for url in source.urls:
            self._by_url.pop(url, None)
        registry = dr.async_get(self.hass)
        device = self._find_device(source_device_identifier(self.entry.entry_id, key))
        if device is not None and remove_device:
            registry.async_remove_device(device.id)
        self._schedule_save()
        self._notify()

    # --- counts ------------------------------------------------------------------

    def sum_counts(self, rows: Iterable[SourceCount]) -> dict[str, int]:
        """Analytics rows matched by name and summed per key (§6.2)."""
        totals: dict[str, int] = {}
        if self._guest:
            return totals
        for row in rows:
            source = self.resolve_name(row.name)
            if source is not None:
                totals[source.key] = totals.get(source.key, 0) + row.count
        return totals

    # --- devices and notification ------------------------------------------------

    @callback
    def async_sync_devices(self) -> None:
        """Make sure every monitored source has a device (§9.3)."""
        for source in self.monitored():
            self._update_device(source, create=True)

    def _update_device(self, source: Source, *, create: bool = False) -> None:
        if not self.is_monitored(source.key):
            return
        registry = dr.async_get(self.hass)
        identifier = source_device_identifier(self.entry.entry_id, source.key)
        device = self._find_device(identifier)
        if device is None:
            if not create:
                return
            hub_identifier = (DOMAIN, self.entry.entry_id)
            hub = self._find_device(hub_identifier) or registry.async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={hub_identifier},
                manufacturer=MANUFACTURER,
                model=MANUFACTURER,
                name=self.entry.title,
            )
            device = registry.async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={identifier},
                manufacturer=MANUFACTURER,
                model=source_model(source.type),
                name=source.name,
            )
            # via_device_id, not via_device: the latter is deprecated in newer
            # Home Assistant and the former is not accepted by 2025.2's
            # async_get_or_create.
            registry.async_update_device(device.id, via_device_id=hub.id)
            return
        registry.async_update_device(
            device.id, name=source.name, model=source_model(source.type)
        )

    def _find_device(self, identifier: tuple[str, str]) -> dr.DeviceEntry | None:
        """This entry's device with ``identifier``.

        ``async_get_device`` is deprecated in newer Home Assistant and its
        replacement does not exist in 2025.2, so search the entry's devices.
        """
        registry = dr.async_get(self.hass)
        for device in dr.async_entries_for_config_entry(registry, self.entry.entry_id):
            if identifier in device.identifiers:
                return device
        return None

    @callback
    def _notify(self) -> None:
        async_dispatcher_send(self.hass, SIGNAL_SOURCES.format(self.entry.entry_id))

    def counts_by_kind(self) -> Mapping[str, Mapping[str, int]]:
        """Alias counts per source, for diagnostics (§14)."""
        return {
            s.key: {"registry_ids": len(s.registry_ids), "urls": len(s.urls)}
            for s in self
        }
