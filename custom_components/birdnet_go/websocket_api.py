"""WebSocket commands and the subscription (architecture.md §10).

The cards' only data source. Shapes are defined in
``frontend/src/types/contract.ts``; the serialisers in this module are the
single place where models become contract JSON, and the services reuse them
where shapes match. The query helpers here (with their short-lived cache) are
shared with ``services.py`` too.
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Awaitable, Callable, Coroutine, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from functools import wraps
import logging
import time as monotonic_time
from typing import Any, Final

from homeassistant.components import websocket_api
from homeassistant.components.http.auth import async_sign_path
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntryChange,
    ConfigEntryState,
)
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
import voluptuous as vol

from .api.errors import (
    BirdNetGoAuthError,
    BirdNetGoConnectionError,
    BirdNetGoError,
    BirdNetGoTimeoutError,
)
from .api.models import (
    DailyCount,
    DailySpecies,
    Detection,
    DetectionPage,
    DetectionQuery,
    PendingDetection,
    SourceInfo,
    SpeciesSummary,
    SunTimes,
)
from .const import (
    DOMAIN,
    MEDIA_SIGN_HOURS,
    MEDIA_SIGN_REUSE_HOURS,
    SIGNAL_AUDIO_LEVEL,
    SIGNAL_DETECTION,
    SIGNAL_PENDING,
    SIGNAL_SOURCES,
    SIGNAL_STREAM_STATE,
    SNAPSHOT_RECENT,
    SOURCE_ACTIVE_WINDOW,
)
from .coordinator import AudioLevel, BirdNetGoCoordinator, CoordinatorData
from .http import (
    loaded_entry,
    media_paths,
    parse_media_path,
    species_image_path_or_none,
)
from .runtime import BirdNetGoConfigEntry
from .sources import Source, source_device_identifier

_LOGGER = logging.getLogger(__name__)

HOURS: Final = 24
WEEK_DAYS: Final = 7
MAX_RANGE_DAYS: Final = 90
QUERY_TTL: Final = 60.0
PAST_DAY_TTL: Final = 600.0
QUERY_CACHE_MAX: Final = 256
SIGN_CACHE_MAX: Final = 4096
CLOSE_GRACE: Final = 2.0  # seconds to tell a removal from an unload

ERR_ENTRY_REQUIRED: Final = "entry_required"
ERR_NOT_FOUND: Final = "not_found"
ERR_NOT_LOADED: Final = "not_loaded"
ERR_UNAVAILABLE: Final = "unavailable"
ERR_AUTH_FAILED: Final = "auth_failed"
ERR_UNKNOWN_SOURCE: Final = "unknown_source"
ERR_NOT_SUPPORTED: Final = "not_supported"

type Json = dict[str, Any]


# --- entry selection -------------------------------------------------------------


class EntryLookupError(Exception):
    """No usable entry; ``code`` is a §10.1 error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def resolve_entry(hass: HomeAssistant, entry_id: str | None) -> BirdNetGoConfigEntry:
    """The entry a request means (§10.1)."""
    if entry_id is not None:
        entry = hass.config_entries.async_get_entry(entry_id)
        if entry is None or entry.domain != DOMAIN:
            raise EntryLookupError(ERR_NOT_FOUND, "No BirdNET-Go entry with that id.")
        if entry.state is not ConfigEntryState.LOADED:
            raise EntryLookupError(
                ERR_NOT_LOADED, "That BirdNET-Go entry is not loaded."
            )
        return entry
    entries = hass.config_entries.async_entries(DOMAIN)
    if not entries:
        raise EntryLookupError(ERR_NOT_FOUND, "No BirdNET-Go server is configured.")
    loaded = [e for e in entries if e.state is ConfigEntryState.LOADED]
    if len(loaded) == 1:
        return loaded[0]
    if not loaded and len(entries) == 1:
        raise EntryLookupError(ERR_NOT_LOADED, "The BirdNET-Go entry is not loaded.")
    raise EntryLookupError(
        ERR_ENTRY_REQUIRED,
        "Several BirdNET-Go servers are configured; pass entry_id.",
    )


# --- time helpers ----------------------------------------------------------------


def server_tz(coordinator: BirdNetGoCoordinator) -> tzinfo:
    """The server's time zone, as far as its health timestamp tells (§7.2).

    The server only reports an offset. When Home Assistant's zone has that
    offset at that moment, take them to be the same place: a named zone is
    right on the other side of a DST change, a fixed offset is not.
    """
    local = dt_util.get_default_time_zone()
    data = coordinator.data
    health = data.health if data is not None else None
    if health is None or health.timestamp is None:
        return local
    offset = health.utc_offset
    if offset is None or health.timestamp.astimezone(local).utcoffset() == offset:
        return local
    return timezone(offset)


def server_today(coordinator: BirdNetGoCoordinator) -> date:
    data = coordinator.data
    return data.server_date if data is not None else coordinator.current_server_date()


def _iso(value: datetime | None, zone: tzinfo | None = None) -> str | None:
    if value is None:
        return None
    if zone is not None:
        value = value.astimezone(zone)
    return value.isoformat()


def _on_day(day: date, clock: time | None, zone: tzinfo) -> str | None:
    if clock is None:
        return None
    return datetime.combine(day, clock.replace(tzinfo=None), tzinfo=zone).isoformat()


def _local_date(value: datetime | None, zone: tzinfo) -> date | None:
    return value.astimezone(zone).date() if value is not None else None


# --- serialisers -----------------------------------------------------------------


@dataclass(slots=True)
class Serializer:
    """Turns one entry's models into contract JSON (§10.2)."""

    entry_id: str
    coordinator: BirdNetGoCoordinator
    zone: tzinfo = field(init=False)
    today: date = field(init=False)

    def __post_init__(self) -> None:
        self.zone = server_tz(self.coordinator)
        self.today = server_today(self.coordinator)

    @classmethod
    def for_entry(cls, entry: BirdNetGoConfigEntry) -> Serializer:
        return cls(entry.entry_id, entry.runtime_data.coordinator)

    @property
    def first_seen(self) -> Mapping[str, datetime | None]:
        data = self.coordinator.data
        return data.first_seen if data is not None else {}

    def species(
        self, scientific_name: str, common_name: str, species_code: str | None
    ) -> Json:
        credit = self.coordinator.image_credits.get(scientific_name)
        return {
            "scientific_name": scientific_name,
            "common_name": common_name,
            "species_code": species_code,
            "image": species_image_path_or_none(self.entry_id, scientific_name),
            "image_credit": None
            if credit is None
            else {
                "author": credit.author_name,
                "license": credit.license_name,
                "license_url": credit.license_url,
                "provider": credit.source_provider,
            },
        }

    def source_ref(self, info: SourceInfo | None) -> Json | None:
        source = self.coordinator.registry.resolve(info)
        if source is None:
            return None
        return {"key": source.key, "name": source.name}

    def detection(self, detection: Detection) -> Json:
        paths = media_paths(self.entry_id, detection)
        return {
            "id": detection.id,
            "detected_at": detection.detected_at.isoformat(),
            "begin_time": _iso(detection.begin_time),
            "end_time": _iso(detection.end_time),
            "species": self.species(
                detection.scientific_name,
                detection.common_name,
                detection.species_code,
            ),
            "confidence": detection.confidence,
            "source": self.source_ref(detection.source),
            "verified": detection.verified,
            "locked": detection.locked,
            "is_new_species": detection.is_new_species,
            "days_since_first_seen": detection.days_since_first_seen or None,
            "media": {"spectrogram": paths.spectrogram, "audio": paths.audio},
        }

    def pending(self, item: PendingDetection) -> Json:
        info = None
        if item.source_id or item.source_name:
            ident = item.source_id
            is_url = ident is not None and "://" in ident
            info = SourceInfo(
                None if is_url else ident,
                ident if is_url else None,
                item.source_name,
                None,
            )
        return {
            "species": self.species(item.scientific_name, item.common_name, None),
            "source": self.source_ref(info),
            "status": item.status,
            "first_detected": item.first_detected.isoformat(),
            "last_updated": item.last_updated.isoformat(),
            "hit_count": item.hit_count,
        }

    def _is_new_in(self, scientific_name: str, start: date, end: date) -> bool:
        seen = _local_date(self.first_seen.get(scientific_name), self.zone)
        return seen is not None and start <= seen <= end

    def daily_stats(self, row: DailySpecies, day: date) -> Json:
        """A ``SpeciesStats`` of one day (``species/daily``)."""
        first_seen = self.first_seen.get(row.scientific_name)
        is_new = (
            row.first_seen_today
            if day == self.today
            else self._is_new_in(row.scientific_name, day, day)
        )
        return {
            "species": self.species(
                row.scientific_name, row.common_name, row.species_code
            ),
            "count": row.count,
            "max_confidence": row.max_confidence,
            "avg_confidence": None,
            "first_heard": _on_day(day, row.first_heard, self.zone),
            "last_heard": _on_day(day, row.latest_heard, self.zone),
            "hourly_counts": list(row.hourly_counts[:HOURS]),
            "first_seen": _iso(first_seen),
            "is_new": is_new,
        }

    def summary_stats(
        self, row: SpeciesSummary, start: date | None, end: date | None
    ) -> Json:
        """A ``SpeciesStats`` of a range (``species/summary``); ``None`` = all."""
        first_seen = self.first_seen.get(row.scientific_name)
        if start is None or end is None:
            is_new = self._is_new_in(
                row.scientific_name,
                self.today - timedelta(days=WEEK_DAYS - 1),
                self.today,
            )
        else:
            is_new = self._is_new_in(row.scientific_name, start, end)
        return {
            "species": self.species(
                row.scientific_name, row.common_name, row.species_code
            ),
            "count": row.count,
            "max_confidence": row.max_confidence,
            "avg_confidence": row.avg_confidence,
            "first_heard": _iso(row.first_heard),
            "last_heard": _iso(row.last_heard),
            "hourly_counts": None,
            "first_seen": _iso(first_seen),
            "is_new": is_new,
        }

    @staticmethod
    def sun(sun: SunTimes | None) -> Json | None:
        if sun is None:
            return None
        return {
            "date": sun.date.isoformat(),
            "civil_dawn": sun.civil_dawn,
            "sunrise": sun.sunrise,
            "sunset": sun.sunset,
            "civil_dusk": sun.civil_dusk,
        }

    @staticmethod
    def days(rows: Iterable[DailyCount]) -> list[Json]:
        return [{"date": r.date.isoformat(), "count": r.count} for r in rows]


# --- snapshot sections (§10.4) -----------------------------------------------------


def _device_id(hass: HomeAssistant, identifier: tuple[str, str]) -> str | None:
    device = dr.async_get(hass).async_get_device(identifiers={identifier})
    return device.id if device is not None else None


def _server_error(coordinator: BirdNetGoCoordinator) -> Json:
    err = coordinator.last_exception
    cause = err.__cause__ if err is not None else None
    if isinstance(cause, BirdNetGoAuthError) or isinstance(err, ConfigEntryAuthFailed):
        code = "auth_failed"
    elif isinstance(cause, BirdNetGoTimeoutError):
        code = "timeout"
    elif isinstance(cause, BirdNetGoConnectionError):
        code = "cannot_connect"
    else:
        code = "server_error"
    message = str(err) if err is not None else "The server reported a problem."
    return {"code": code, "message": message or code}


def section_entry(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> Json:
    return {
        "entry_id": entry.entry_id,
        "title": entry.title,
        "access_mode": entry.runtime_data.client.access.mode.value,
        "device_id": _device_id(hass, (DOMAIN, entry.entry_id)),
    }


def section_server(entry: BirdNetGoConfigEntry, ser: Serializer) -> Json:
    coordinator = entry.runtime_data.coordinator
    data = coordinator.data
    health = data.health if data is not None else None
    healthy = health is not None and health.status.lower() in ("healthy", "ok")
    online = coordinator.last_update_success and healthy
    error: Json | None = None
    if not online:
        if coordinator.last_update_success and health is not None:
            error = {
                "code": "server_error",
                "message": f"BirdNET-Go reports status {health.status}.",
            }
        else:
            error = _server_error(coordinator)
    return {
        "online": online,
        "stream_connected": coordinator.stream_connected,
        "audio_stream_connected": coordinator.audio_stream_connected,
        "version": health.version if health else None,
        "build_date": _iso(health.build_date) if health else None,
        "database_status": health.database_status if health else None,
        "started_at": _iso(data.started_at, ser.zone) if data else None,
        "cpu_percent": health.cpu_percent if health else None,
        "memory_percent": health.memory_used_percent if health else None,
        "disk_used_percent": health.disk_used_percent if health else None,
        "disk_free_gb": health.disk_free_gb if health else None,
        "disk_total_gb": health.disk_total_gb if health else None,
        "last_update": _iso(coordinator.tier_runs.fast, ser.zone),
        "error": error,
    }


def section_summary(data: CoordinatorData, ser: Serializer) -> Json:
    top = data.top_species_today
    last_new = data.last_new_species
    return {
        "date": data.server_date.isoformat(),
        "detections_today": data.detections_today,
        "species_today": data.species_today_count,
        "detections_week": data.detections_week,
        "species_week": data.species_week_count,
        "species_total": data.species_total,
        "new_species_today": [
            ser.species(s.scientific_name, s.common_name, s.species_code)
            for s in data.new_species_today
        ],
        "top_species_today": None
        if top is None
        else {
            "species": ser.species(
                top.scientific_name, top.common_name, top.species_code
            ),
            "count": top.count,
        },
        "last_new_species": None
        if last_new is None or last_new.first_heard is None
        else {
            "species": ser.species(
                last_new.scientific_name, last_new.common_name, last_new.species_code
            ),
            "first_seen": last_new.first_heard.isoformat(),
        },
    }


def section_species_today(data: CoordinatorData, ser: Serializer) -> list[Json]:
    return [ser.daily_stats(row, data.server_date) for row in data.species_today]


def section_activity(data: CoordinatorData, ser: Serializer) -> Json:
    return {
        "days": ser.days(data.daily_counts),
        "hourly_today": list(data.hourly_today),
        "sun": ser.sun(data.sun),
    }


def section_sources(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry, ser: Serializer
) -> list[Json]:
    coordinator = entry.runtime_data.coordinator
    registry = entry.runtime_data.sources
    data = coordinator.data
    counts = data.source_counts_today if data is not None else {}
    privileged = coordinator.client.access.privileged
    now = dt_util.utcnow()
    rows = []
    for source in sorted(registry.monitored(), key=lambda s: s.name.casefold()):
        last = coordinator.last_by_source.get(source.key)
        level = coordinator.audio_levels.get(source.key)
        rows.append(
            {
                "key": source.key,
                "name": source.name,
                "type": source.type,
                "device_id": _device_id(
                    hass, source_device_identifier(entry.entry_id, source.key)
                ),
                "present": source.present,
                "active": last is not None
                and now - last.detected_at <= SOURCE_ACTIVE_WINDOW,
                "last_detection": ser.detection(last) if last is not None else None,
                "detections_today": counts.get(source.key, 0) if privileged else None,
                "level": level.level if level is not None else None,
                "clipping": level.clipping if level is not None else None,
            }
        )
    return rows


SECTIONS: Final = (
    "entry",
    "server",
    "summary",
    "latest",
    "recent",
    "species_today",
    "activity",
    "sources",
)


def build_sections(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry, names: Iterable[str]
) -> Json:
    """The named top-level sections of a snapshot."""
    coordinator = entry.runtime_data.coordinator
    data = coordinator.data
    ser = Serializer.for_entry(entry)
    out: Json = {}
    for name in names:
        if name == "entry":
            out[name] = section_entry(hass, entry)
        elif name == "server":
            out[name] = section_server(entry, ser)
        elif name == "summary":
            out[name] = section_summary(data, ser)
        elif name == "latest":
            latest = coordinator.latest
            out[name] = ser.detection(latest) if latest is not None else None
        elif name == "recent":
            out[name] = [
                ser.detection(d) for d in list(coordinator.recent)[:SNAPSHOT_RECENT]
            ]
        elif name == "species_today":
            out[name] = section_species_today(data, ser)
        elif name == "activity":
            out[name] = section_activity(data, ser)
        elif name == "sources":
            out[name] = section_sources(hass, entry, ser)
    return out


# --- queries shared with the services ----------------------------------------------


@dataclass(slots=True)
class QueryCache:
    items: OrderedDict[tuple[Any, ...], tuple[float, Any]] = field(
        default_factory=OrderedDict
    )
    hooked: set[str] = field(default_factory=set)

    def drop_entry(self, entry_id: str) -> None:
        for key in [k for k in self.items if k[0] == entry_id]:
            del self.items[key]
        self.hooked.discard(entry_id)


DATA_QUERIES: HassKey[QueryCache] = HassKey(f"{DOMAIN}_queries")


async def _cached[T](
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    key: tuple[Any, ...],
    ttl: float,
    fetch: Callable[[], Awaitable[T]],
) -> T:
    """``fetch()``, remembered for ``ttl`` seconds per entry and key."""
    cache = hass.data.get(DATA_QUERIES)
    if cache is None:
        cache = hass.data[DATA_QUERIES] = QueryCache()
    entry_id = entry.entry_id
    if entry_id not in cache.hooked:
        cache.hooked.add(entry_id)
        entry.async_on_unload(lambda: cache.drop_entry(entry_id))
    full_key = (entry_id, *key)
    now = monotonic_time.monotonic()
    hit = cache.items.get(full_key)
    if hit is not None and hit[0] > now:
        cache.items.move_to_end(full_key)
        value: T = hit[1]
        return value
    result = await fetch()
    cache.items[full_key] = (now + ttl, result)
    cache.items.move_to_end(full_key)
    while len(cache.items) > QUERY_CACHE_MAX:
        cache.items.popitem(last=False)
    return result


def _day_ttl(entry: BirdNetGoConfigEntry, day: date) -> float:
    today = server_today(entry.runtime_data.coordinator)
    return PAST_DAY_TTL if day < today else QUERY_TTL


async def async_species_daily(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry, day: date
) -> tuple[DailySpecies, ...]:
    """One day's species, most first; today comes from coordinator data."""
    coordinator = entry.runtime_data.coordinator
    if coordinator.data is not None and day == coordinator.data.server_date:
        return coordinator.data.species_today
    rows = await _cached(
        hass,
        entry,
        ("species_daily", day),
        _day_ttl(entry, day),
        lambda: coordinator.client.species_daily(day),
    )
    return tuple(
        sorted((r for r in rows if r.count > 0), key=lambda r: r.count, reverse=True)
    )


async def async_species_summary(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    start: date | None,
    end: date | None,
) -> tuple[SpeciesSummary, ...]:
    """A range's species, most first; all time from coordinator data."""
    coordinator = entry.runtime_data.coordinator
    if start is None or end is None:
        rows: tuple[SpeciesSummary, ...] = (
            coordinator.data.species_all if coordinator.data is not None else ()
        )
    else:
        rows = await _cached(
            hass,
            entry,
            ("species_summary", start, end),
            QUERY_TTL,
            lambda: coordinator.client.species_summary(start, end),
        )
    return tuple(
        sorted((r for r in rows if r.count > 0), key=lambda r: r.count, reverse=True)
    )


async def async_sun(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry, day: date
) -> SunTimes | None:
    """Sun times for a day; ``None`` when unknown or the request fails."""
    coordinator = entry.runtime_data.coordinator
    if coordinator.data is not None and day == coordinator.data.server_date:
        return coordinator.data.sun
    try:
        return await _cached(
            hass,
            entry,
            ("sun", day),
            _day_ttl(entry, day),
            lambda: coordinator.client.sun(day),
        )
    except BirdNetGoAuthError:
        raise
    except BirdNetGoError as err:
        _LOGGER.debug("Fetching sun times for %s failed: %s", day, err)
        return None


async def async_daily_counts(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    start: date,
    end: date,
    species: str | None,
) -> tuple[DailyCount, ...]:
    """Detections per day, oldest first, one row per day, zero-filled."""
    coordinator = entry.runtime_data.coordinator
    data = coordinator.data
    if (
        data is not None
        and species is None
        and end == data.server_date
        and (end - start).days == WEEK_DAYS - 1
        and data.daily_counts
    ):
        return data.daily_counts
    rows = await _cached(
        hass,
        entry,
        ("daily_counts", start, end, species),
        QUERY_TTL,
        lambda: coordinator.client.daily_counts(start, end, species),
    )
    by_day = {r.date: r.count for r in rows}
    span = (end - start).days
    return tuple(
        DailyCount(day, by_day.get(day, 0))
        for day in (start + timedelta(days=n) for n in range(span + 1))
    )


async def async_detections(
    entry: BirdNetGoConfigEntry, query: DetectionQuery
) -> DetectionPage:
    return await entry.runtime_data.client.detections(query)


def effective_floor(entry: BirdNetGoConfigEntry, requested: float | None) -> float:
    """The larger of the request's floor and the ``min_confidence`` option."""
    option = entry.runtime_data.coordinator.min_confidence
    return max(option, requested or 0.0)


def find_source_by_key(entry: BirdNetGoConfigEntry, key: str) -> Source | None:
    return entry.runtime_data.sources.get(key)


# --- command plumbing --------------------------------------------------------------


type Handler = Callable[
    [HomeAssistant, websocket_api.ActiveConnection, Json, BirdNetGoConfigEntry],
    Coroutine[Any, Any, None],
]


def _entry_command(
    func: Handler,
) -> Callable[
    [HomeAssistant, websocket_api.ActiveConnection, Json], Coroutine[Any, Any, None]
]:
    """Resolve the entry and map client errors to §10.1 codes."""

    @wraps(func)
    async def wrapper(
        hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: Json
    ) -> None:
        try:
            entry = resolve_entry(hass, msg.get("entry_id"))
        except EntryLookupError as err:
            connection.send_error(msg["id"], err.code, str(err))
            return
        try:
            await func(hass, connection, msg, entry)
        except BirdNetGoAuthError as err:
            connection.send_error(
                msg["id"],
                ERR_AUTH_FAILED,
                f"BirdNET-Go rejected the credentials: {err}",
            )
        except BirdNetGoError as err:
            connection.send_error(
                msg["id"], ERR_UNAVAILABLE, f"BirdNET-Go is unavailable: {err}"
            )

    return wrapper


def _dates_in_order(value: Json) -> Json:
    start, end = value.get("start_date"), value.get("end_date")
    if start is not None and end is not None and start > end:
        raise vol.Invalid("start_date must not be after end_date")
    return value


def _range_at_most(days: int) -> Callable[[Json], Json]:
    def check(value: Json) -> Json:
        start, end = value.get("start_date"), value.get("end_date")
        if start is not None and end is not None and (end - start).days >= days:
            raise vol.Invalid(f"the range spans more than {days} days")
        return value

    return check


ENTRY_ID = vol.Optional("entry_id")
DATES: dict[vol.Marker, Any] = {
    vol.Inclusive("start_date", "dates"): cv.date,
    vol.Inclusive("end_date", "dates"): cv.date,
}


# --- birdnet_go/entries ------------------------------------------------------------


@websocket_api.websocket_command(
    vol.All(vol.Schema({vol.Required("type"): "birdnet_go/entries"}))
)
@callback
def ws_entries(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: Json
) -> None:
    """Every BirdNET-Go config entry, loaded or not (§10.3)."""
    entries = []
    for entry in hass.config_entries.async_entries(DOMAIN):
        loaded = entry.state is ConfigEntryState.LOADED
        runtime = entry.runtime_data if loaded else None
        data = runtime.coordinator.data if runtime is not None else None
        entries.append(
            {
                "entry_id": entry.entry_id,
                "title": entry.title,
                "loaded": loaded,
                "access_mode": runtime.client.access.mode.value if runtime else None,
                "version": data.health.version if data is not None else None,
            }
        )
    connection.send_result(msg["id"], {"entries": entries})


# --- birdnet_go/subscribe ----------------------------------------------------------


class Subscription:
    """One ``birdnet_go/subscribe``: a snapshot, then changed sections (§10.4)."""

    def __init__(
        self,
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg_id: int,
        entry: BirdNetGoConfigEntry,
    ) -> None:
        self.hass = hass
        self.connection = connection
        self.msg_id = msg_id
        self.entry = entry
        self.entry_id = entry.entry_id
        self.sent: Json = {}
        self._dirty: set[str] = set()
        self._flush_scheduled = False
        self._unsubs: list[CALLBACK_TYPE] = []
        self._unsub_entry: CALLBACK_TYPE | None = None
        self._unsub_grace: CALLBACK_TYPE | None = None
        self._closed = False
        self._closing = False

    def _send_event(self, event: Json) -> None:
        self.connection.send_message(websocket_api.event_message(self.msg_id, event))

    @callback
    def start(self, *, levels: bool, pending: bool) -> None:
        entry_id = self.entry_id
        coordinator = self.entry.runtime_data.coordinator
        connect = async_dispatcher_connect
        self._unsubs += [
            connect(self.hass, SIGNAL_DETECTION.format(entry_id), self._on_detection),
            connect(self.hass, SIGNAL_STREAM_STATE.format(entry_id), self._on_stream),
            connect(self.hass, SIGNAL_AUDIO_LEVEL.format(entry_id), self._on_audio),
            connect(self.hass, SIGNAL_SOURCES.format(entry_id), self._on_sources),
            coordinator.async_add_listener(self._on_refresh),
        ]
        if pending:
            self._unsubs.append(
                connect(self.hass, SIGNAL_PENDING.format(entry_id), self._on_pending)
            )
        if levels:
            self._unsubs.append(
                coordinator.async_subscribe_live_levels(self._on_levels)
            )
        self._unsub_entry = async_dispatcher_connect(
            self.hass, SIGNAL_CONFIG_ENTRY_CHANGED, self._on_entry_changed
        )

        self.sent = build_sections(self.hass, self.entry, SECTIONS)
        self._send_event({"type": "snapshot", "snapshot": self.sent})
        if pending and coordinator.pending:
            self._on_pending()

    @callback
    def _on_detection(
        self, _detection: Detection, _source_key: str | None, _is_new: bool
    ) -> None:
        self.mark("latest", "recent", "sources")

    @callback
    def _on_stream(self) -> None:
        self.mark("server")

    @callback
    def _on_audio(self, _changed: frozenset[str]) -> None:
        # The audio stream's connected flag is signalled here too.
        self.mark("sources", "server")

    @callback
    def _on_sources(self) -> None:
        self.mark("sources")

    @callback
    def _on_refresh(self) -> None:
        self.mark("server", "summary", "species_today", "activity", "sources")

    @callback
    def _on_grace_over(self, _now: datetime) -> None:
        self._finish("unloaded")

    @callback
    def mark(self, *sections: str) -> None:
        """Note changed sections; one ``update`` per event-loop turn."""
        if self._closed:
            return
        self._dirty.update(sections)
        if not self._flush_scheduled:
            self._flush_scheduled = True
            self.hass.loop.call_soon(self._flush)

    @callback
    def _flush(self) -> None:
        self._flush_scheduled = False
        if self._closed or not self._dirty:
            return
        names, self._dirty = self._dirty, set()
        built = build_sections(self.hass, self.entry, sorted(names))
        changes = {k: v for k, v in built.items() if self.sent.get(k) != v}
        if not changes:
            return
        self.sent.update(changes)
        self._send_event({"type": "update", "changes": changes})

    @callback
    def _on_pending(self) -> None:
        if self._closed:
            return
        ser = Serializer.for_entry(self.entry)
        items = self.entry.runtime_data.coordinator.pending
        self._send_event(
            {"type": "pending", "pending": [ser.pending(p) for p in items]}
        )

    @callback
    def _on_levels(self, levels: Mapping[str, AudioLevel]) -> None:
        if self._closed:
            return
        registry = self.entry.runtime_data.sources
        payload = {
            key: {"level": level.level, "clipping": level.clipping}
            for key, level in levels.items()
            if registry.is_monitored(key)
        }
        if payload:
            self._send_event({"type": "levels", "levels": payload})

    @callback
    def _on_entry_changed(self, change: ConfigEntryChange, entry: Any) -> None:
        """Send ``closed`` once the entry is unloaded or removed (§10.4).

        An unload comes first in both cases; what follows tells them apart:
        removal, a new setup (reload), or nothing (disable, plain unload).
        """
        if entry.entry_id != self.entry_id:
            return
        if change is ConfigEntryChange.REMOVED:
            self._finish("removed")
        elif not self._closing:
            if entry.state is not ConfigEntryState.LOADED:
                self._closing = self._closed = True
                self._detach()
                self._unsub_grace = async_call_later(
                    self.hass, CLOSE_GRACE, self._on_grace_over
                )
        elif entry.state is ConfigEntryState.SETUP_IN_PROGRESS:
            self._finish("unloaded")

    @callback
    def _finish(self, reason: str) -> None:
        if self.connection.subscriptions.get(self.msg_id) == self.close:
            self.connection.subscriptions.pop(self.msg_id, None)
            self._send_event({"type": "closed", "reason": reason})
        self.close()

    def _detach(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs = []

    @callback
    def close(self) -> None:
        """The client unsubscribed or disconnected, or the entry went away."""
        self._closed = True
        self._detach()
        for unsub in (self._unsub_entry, self._unsub_grace):
            if unsub is not None:
                unsub()
        self._unsub_entry = self._unsub_grace = None


@websocket_api.websocket_command(
    {
        vol.Required("type"): "birdnet_go/subscribe",
        ENTRY_ID: cv.string,
        vol.Optional("levels", default=False): cv.boolean,
        vol.Optional("pending", default=False): cv.boolean,
    }
)
@websocket_api.async_response
@_entry_command
async def ws_subscribe(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: Json,
    entry: BirdNetGoConfigEntry,
) -> None:
    """Snapshot, then updates, levels and pending lists (§10.4)."""
    subscription = Subscription(hass, connection, msg["id"], entry)
    connection.subscriptions[msg["id"]] = subscription.close
    connection.send_result(msg["id"])
    subscription.start(levels=msg["levels"], pending=msg["pending"])


# --- birdnet_go/species ------------------------------------------------------------


@websocket_api.websocket_command(
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "birdnet_go/species",
                ENTRY_ID: cv.string,
                vol.Optional("period", default="today"): vol.In(
                    ["today", "week", "all"]
                ),
                **DATES,
                vol.Optional("limit"): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=500)
                ),
            }
        ),
        _dates_in_order,
    )
)
@websocket_api.async_response
@_entry_command
async def ws_species(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: Json,
    entry: BirdNetGoConfigEntry,
) -> None:
    """A species list for a period (§10.5)."""
    ser = Serializer.for_entry(entry)
    today = ser.today
    start: date | None
    end: date | None
    if "start_date" in msg:
        period = "custom"
        start, end = msg["start_date"], msg["end_date"]
        if start == end:
            daily = await async_species_daily(hass, entry, start)
            rows = [ser.daily_stats(r, start) for r in daily]
        else:
            summary = await async_species_summary(hass, entry, start, end)
            rows = [ser.summary_stats(r, start, end) for r in summary]
    else:
        period = msg["period"]
        data = entry.runtime_data.coordinator.data
        if period == "today":
            start = end = today
            rows = [ser.daily_stats(r, today) for r in data.species_today]
        elif period == "week":
            start, end = today - timedelta(days=WEEK_DAYS - 1), today
            week = sorted(data.species_week, key=lambda r: r.count, reverse=True)
            rows = [ser.summary_stats(r, start, end) for r in week]
        else:
            start = end = None
            all_time = await async_species_summary(hass, entry, None, None)
            rows = [ser.summary_stats(r, None, None) for r in all_time]
    limit = msg.get("limit")
    connection.send_result(
        msg["id"],
        {
            "period": period,
            "start_date": start.isoformat() if start else None,
            "end_date": end.isoformat() if end else None,
            "species": rows[:limit] if limit else rows,
            "species_count": len(rows),
            "detections": sum(r["count"] for r in rows),
        },
    )


# --- birdnet_go/detections ---------------------------------------------------------


@websocket_api.websocket_command(
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "birdnet_go/detections",
                ENTRY_ID: cv.string,
                vol.Optional("limit", default=20): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=100)
                ),
                vol.Optional("offset", default=0): vol.All(
                    vol.Coerce(int), vol.Range(min=0)
                ),
                vol.Optional("species"): vol.All(cv.string, vol.Length(min=1, max=200)),
                vol.Optional("source"): vol.All(cv.string, vol.Length(min=1, max=200)),
                **DATES,
                vol.Optional("min_confidence"): vol.All(
                    vol.Coerce(float), vol.Range(min=0, max=1)
                ),
            }
        ),
        _dates_in_order,
    )
)
@websocket_api.async_response
@_entry_command
async def ws_detections(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: Json,
    entry: BirdNetGoConfigEntry,
) -> None:
    """A page of detections, newest first (§10.6)."""
    source_name = None
    if (key := msg.get("source")) is not None:
        if entry.runtime_data.sources.guest:
            connection.send_error(
                msg["id"],
                ERR_NOT_SUPPORTED,
                "Sources are not known in guest mode.",
            )
            return
        source = find_source_by_key(entry, key)
        if source is None:
            connection.send_error(
                msg["id"], ERR_UNKNOWN_SOURCE, f"No source with key {key!r}."
            )
            return
        source_name = source.name
    floor = effective_floor(entry, msg.get("min_confidence"))
    page = await async_detections(
        entry,
        DetectionQuery(
            limit=msg["limit"],
            offset=msg["offset"],
            species=msg.get("species"),
            source=source_name,
            start_date=msg.get("start_date"),
            end_date=msg.get("end_date"),
            min_confidence=floor or None,
        ),
    )
    ser = Serializer.for_entry(entry)
    connection.send_result(
        msg["id"],
        {
            "detections": [ser.detection(d) for d in page.items],
            "total": page.total,
            "limit": msg["limit"],
            "offset": msg["offset"],
        },
    )


# --- birdnet_go/activity/day -------------------------------------------------------


@websocket_api.websocket_command(
    {
        vol.Required("type"): "birdnet_go/activity/day",
        ENTRY_ID: cv.string,
        vol.Optional("date"): cv.date,
    }
)
@websocket_api.async_response
@_entry_command
async def ws_activity_day(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: Json,
    entry: BirdNetGoConfigEntry,
) -> None:
    """Hour-by-hour activity for one date (§10.7)."""
    ser = Serializer.for_entry(entry)
    day: date = msg.get("date", ser.today)
    if day > ser.today:
        connection.send_error(
            msg["id"], websocket_api.ERR_INVALID_FORMAT, "date is in the future"
        )
        return
    rows = await async_species_daily(hass, entry, day)
    sun = await async_sun(hass, entry, day)
    hourly = [0] * HOURS
    for row in rows:
        for hour, count in enumerate(row.hourly_counts[:HOURS]):
            hourly[hour] += count
    connection.send_result(
        msg["id"],
        {
            "date": day.isoformat(),
            "total": sum(r.count for r in rows),
            "hourly_totals": hourly,
            "species": [ser.daily_stats(r, day) for r in rows],
            "sun": ser.sun(sun),
        },
    )


# --- birdnet_go/activity/range -----------------------------------------------------


@websocket_api.websocket_command(
    vol.All(
        vol.Schema(
            {
                vol.Required("type"): "birdnet_go/activity/range",
                ENTRY_ID: cv.string,
                vol.Optional("days", default=WEEK_DAYS): vol.All(
                    vol.Coerce(int), vol.Range(min=1, max=MAX_RANGE_DAYS)
                ),
                **DATES,
                vol.Optional("species"): vol.All(cv.string, vol.Length(min=1, max=200)),
            }
        ),
        _dates_in_order,
        _range_at_most(MAX_RANGE_DAYS),
    )
)
@websocket_api.async_response
@_entry_command
async def ws_activity_range(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: Json,
    entry: BirdNetGoConfigEntry,
) -> None:
    """Detections per day (§10.8)."""
    if "start_date" in msg:
        start, end = msg["start_date"], msg["end_date"]
    else:
        end = server_today(entry.runtime_data.coordinator)
        start = end - timedelta(days=msg["days"] - 1)
    rows = await async_daily_counts(hass, entry, start, end, msg.get("species"))
    connection.send_result(
        msg["id"],
        {
            "start_date": start.isoformat(),
            "end_date": end.isoformat(),
            "days": Serializer.days(rows),
            "total": sum(r.count for r in rows),
        },
    )


# --- birdnet_go/media/sign ---------------------------------------------------------


@dataclass(slots=True)
class SignCache:
    items: OrderedDict[tuple[str, str], tuple[str, datetime]] = field(
        default_factory=OrderedDict
    )


DATA_SIGNED: HassKey[SignCache] = HassKey(f"{DOMAIN}_signed")


@websocket_api.websocket_command(
    {
        vol.Required("type"): "birdnet_go/media/sign",
        ENTRY_ID: cv.string,
        vol.Required("paths"): vol.All(
            [vol.All(cv.string, vol.Length(min=1, max=512))],
            vol.Length(min=1, max=100),
        ),
    }
)
@callback
def ws_media_sign(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: Json
) -> None:
    """Signed URLs for media paths (§10.9, §11.2).

    Paths that are not media paths of a loaded entry are left out of ``urls``
    rather than failing the batch, so one odd path cannot blank a whole card.
    """
    paths: list[str] = []
    for path in dict.fromkeys(msg["paths"]):
        parsed = parse_media_path(path)
        if parsed is None or loaded_entry(hass, parsed.entry_id) is None:
            _LOGGER.debug("Not signing %r: not a media path of a loaded entry", path)
            continue
        paths.append(path)

    cache = hass.data.get(DATA_SIGNED)
    if cache is None:
        cache = hass.data[DATA_SIGNED] = SignCache()
    token_id = connection.refresh_token_id or ""
    now = dt_util.utcnow()
    reuse = timedelta(hours=MEDIA_SIGN_REUSE_HOURS)
    lifetime = timedelta(hours=MEDIA_SIGN_HOURS)
    urls: dict[str, str] = {}
    earliest: datetime | None = None
    for path in paths:
        key = (token_id, path)
        hit = cache.items.get(key)
        if hit is not None and hit[1] - now > reuse:
            url, expires = hit
            cache.items.move_to_end(key)
        else:
            signed = async_sign_path(
                hass, path, lifetime, refresh_token_id=connection.refresh_token_id
            )
            # Keep the caller's (percent-encoded) path; the signature covers
            # the decoded path, which is what Home Assistant compares.
            url = f"{path}?{signed.partition('?')[2]}"
            expires = now + lifetime
            cache.items[key] = (url, expires)
            while len(cache.items) > SIGN_CACHE_MAX:
                cache.items.popitem(last=False)
        urls[path] = url
        earliest = expires if earliest is None or expires < earliest else earliest
    if earliest is None:
        earliest = now + lifetime  # nothing signed
    connection.send_result(
        msg["id"],
        {"urls": urls, "expires_at": dt_util.as_local(earliest).isoformat()},
    )


# --- registration ------------------------------------------------------------------


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Register the WebSocket commands."""
    for command in (
        ws_entries,
        ws_subscribe,
        ws_species,
        ws_detections,
        ws_activity_day,
        ws_activity_range,
        ws_media_sign,
    ):
        websocket_api.async_register_command(hass, command)
