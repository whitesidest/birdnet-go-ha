"""Typed values returned by the client, and their parsers (architecture.md §4).

Parsing is tolerant: unknown keys are ignored, a missing or wrongly typed
optional field becomes ``None`` (or its default), and a list item that lacks a
required field is skipped and logged at debug level. ``BirdNetGoParseError`` is
raised only when the top level of a payload is not the expected object or
array. Nothing here stores coordinates, weather or clip file names.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from enum import StrEnum
import logging
import math
import re
from typing import Any

from .errors import BirdNetGoParseError

_LOGGER = logging.getLogger(__name__)

type JsonObject = Mapping[str, Any]

HOURS_PER_DAY = 24


# --- field coercion ------------------------------------------------------------


def _str(value: Any) -> str | None:
    """A non-empty string, or ``None``."""
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return None


def _ident(value: Any) -> str | None:
    """An identifier given as a string or an integer."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return str(value)
    return _str(value)


def _float(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        number = float(value)
    elif isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            return None
    else:
        return None
    return number if math.isfinite(number) else None


def _int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    number = _float(value)
    if number is None:
        return None
    return int(number)


def _bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "1", "yes"):
            return True
        if lowered in ("false", "0", "no"):
            return False
    if isinstance(value, int):
        return value != 0
    return None


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


_FRACTION = re.compile(r"(\.\d{6})\d+")


def _datetime(value: Any) -> datetime | None:
    """An aware datetime from RFC 3339 text (any fraction) or unix seconds."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        try:
            return datetime.fromtimestamp(value, UTC)
        except (OverflowError, OSError, ValueError):
            return None
    text = _str(value)
    if text is None:
        return None
    text = _FRACTION.sub(r"\1", text)
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _date(value: Any) -> date | None:
    text = _str(value)
    if text is None:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def _time(value: Any) -> time | None:
    text = _str(value)
    if text is None:
        return None
    text = _FRACTION.sub(r"\1", text)
    try:
        return time.fromisoformat(text)
    except ValueError:
        return None


_GO_DURATION_PART = re.compile(r"(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)")
_GO_DURATION_UNITS = {
    "h": 3600.0,
    "m": 60.0,
    "s": 1.0,
    "ms": 1e-3,
    "us": 1e-6,
    "µs": 1e-6,
    "μs": 1e-6,
    "ns": 1e-9,
}


def parse_go_duration(value: Any) -> float | None:
    """Seconds in a Go duration string such as ``"247h29m16.18s"``."""
    text = _str(value)
    if text is None:
        return None
    parts = _GO_DURATION_PART.findall(text)
    if not parts or "".join(n + u for n, u in parts) != text:
        return None
    return sum(float(number) * _GO_DURATION_UNITS[unit] for number, unit in parts)


def _object(payload: Any, what: str) -> JsonObject:
    if not isinstance(payload, Mapping):
        raise BirdNetGoParseError(
            f"{what}: expected a JSON object, got {type(payload).__name__}"
        )
    return payload


def _array(payload: Any, what: str) -> list[Any]:
    if not isinstance(payload, list):
        raise BirdNetGoParseError(
            f"{what}: expected a JSON array, got {type(payload).__name__}"
        )
    return payload


def _wrapped_array(payload: Any, key: str, what: str) -> list[Any]:
    """The list under ``key`` of an object; a bare list is accepted too."""
    if isinstance(payload, list):
        return payload
    items = _object(payload, what).get(key)
    if items is None:
        return []
    return _array(items, f"{what}.{key}")


def _parse_items[T](
    items: list[Any], parse: Callable[[Any], T], what: str
) -> tuple[T, ...]:
    """Parse every item, skipping (and logging) the ones that do not parse."""
    parsed: list[T] = []
    for index, item in enumerate(items):
        try:
            parsed.append(parse(item))
        except BirdNetGoParseError as err:
            _LOGGER.debug("Skipping %s item %d: %s", what, index, err)
    return tuple(parsed)


def _required[T](value: T | None, name: str, what: str) -> T:
    if value is None:
        raise BirdNetGoParseError(f"{what}: missing or invalid {name!r}")
    return value


# --- access ----------------------------------------------------------------------


class AccessMode(StrEnum):
    """How the integration reaches the server (§3.1)."""

    OPEN = "open"
    PASSWORD = "password"
    GUEST = "guest"


@dataclass(frozen=True, slots=True)
class AppConfig:
    """The parts of ``GET /app/config`` the integration uses."""

    version: str | None
    base_path: str
    security_enabled: bool
    access_allowed: bool
    private_mode: bool
    basic_auth_enabled: bool
    oauth_providers: tuple[str, ...]

    @classmethod
    def from_dict(cls, payload: Any) -> AppConfig:
        data = _object(payload, "app/config")
        security = data.get("security")
        if not isinstance(security, Mapping):
            security = {}
        auth = security.get("authConfig")
        if not isinstance(auth, Mapping):
            auth = {}
        providers = auth.get("enabledProviders")
        return cls(
            version=_str(data.get("version")),
            base_path=_str(data.get("basePath")) or "",
            security_enabled=bool(_bool(security.get("enabled"))),
            access_allowed=bool(_bool(security.get("accessAllowed"))),
            private_mode=bool(_bool(security.get("privateMode"))),
            basic_auth_enabled=bool(_bool(auth.get("basicEnabled"))),
            oauth_providers=tuple(
                name
                for name in (
                    _str(p) for p in (providers if isinstance(providers, list) else [])
                )
                if name
            ),
        )


@dataclass(frozen=True, slots=True)
class AccessState:
    """The outcome of ``async_connect()``."""

    mode: AccessMode
    security_enabled: bool
    private_mode: bool
    via_bypass: bool
    version: str | None

    @property
    def privileged(self) -> bool:
        """Every endpoint is available and sources have names."""
        return self.mode is not AccessMode.GUEST


# --- health ------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Health:
    """``GET /health``."""

    status: str
    version: str | None
    build_date: datetime | None
    database_status: str | None
    timestamp: datetime | None
    uptime_seconds: float | None
    cpu_percent: float | None
    memory_used_percent: float | None
    memory_used_mb: float | None
    memory_total_mb: float | None
    disk_used_percent: float | None
    disk_free_gb: float | None
    disk_total_gb: float | None

    @property
    def started_at(self) -> datetime | None:
        if self.timestamp is None or self.uptime_seconds is None:
            return None
        return self.timestamp - timedelta(seconds=self.uptime_seconds)

    @property
    def utc_offset(self) -> timedelta | None:
        return self.timestamp.utcoffset() if self.timestamp else None

    @classmethod
    def from_dict(cls, payload: Any) -> Health:
        data = _object(payload, "health")
        system = data.get("system")
        if not isinstance(system, Mapping):
            system = {}
        memory = system.get("memory")
        if not isinstance(memory, Mapping):
            memory = {}
        disk = system.get("disk_space")
        if not isinstance(disk, Mapping):
            disk = {}
        uptime = _float(data.get("uptime_seconds"))
        if uptime is None:
            uptime = parse_go_duration(data.get("uptime"))
        return cls(
            status=_str(data.get("status")) or "unknown",
            version=_str(data.get("version")),
            build_date=_datetime(data.get("build_date")),
            database_status=_str(data.get("database_status")),
            timestamp=_datetime(data.get("timestamp")),
            uptime_seconds=uptime,
            cpu_percent=_float(system.get("cpu_usage")),
            memory_used_percent=_float(memory.get("used_percent")),
            memory_used_mb=_float(memory.get("used_mb")),
            memory_total_mb=_float(memory.get("total_mb")),
            disk_used_percent=_float(disk.get("used_percent")),
            disk_free_gb=_float(disk.get("free_gb")),
            disk_total_gb=_float(disk.get("total_gb")),
        )


# --- detections --------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class SourceInfo:
    """The source aliases one payload carried (§6)."""

    registry_id: str | None
    url: str | None = field(repr=False)
    display_name: str | None
    type: str | None

    @classmethod
    def from_dict(cls, payload: Any) -> SourceInfo | None:
        """``None`` when the payload carried no usable source."""
        if not isinstance(payload, Mapping):
            return None
        ident = _ident(payload.get("id"))
        is_url = ident is not None and "://" in ident
        info = cls(
            registry_id=None if is_url else ident,
            url=ident if is_url else None,
            display_name=_str(payload.get("displayName")),
            type=_str(payload.get("type")),
        )
        if info.registry_id is info.url is info.display_name is None:
            return None
        return info


@dataclass(frozen=True, slots=True)
class BirdImage:
    """Credit for the species picture, from SSE ``birdImage``."""

    author_name: str | None
    license_name: str | None
    license_url: str | None
    source_provider: str | None

    @classmethod
    def from_dict(cls, payload: Any) -> BirdImage | None:
        if not isinstance(payload, Mapping):
            return None
        image = cls(
            author_name=_str(payload.get("authorName")),
            license_name=_str(payload.get("licenseName")),
            license_url=_str(payload.get("licenseURL")),
            source_provider=_str(payload.get("sourceProvider")),
        )
        if all(
            value is None
            for value in (
                image.author_name,
                image.license_name,
                image.license_url,
                image.source_provider,
            )
        ):
            return None
        return image


def _detected_at(data: JsonObject) -> datetime | None:
    """``date`` + ``time`` in the offset of ``timestamp``; see §4.3."""
    timestamp = _datetime(data.get("timestamp"))
    day = _date(data.get("date"))
    clock = _time(data.get("time"))
    if day is None or clock is None:
        return timestamp
    reference = timestamp or _datetime(data.get("beginTime"))
    zone = reference.tzinfo if reference is not None else UTC
    return datetime.combine(day, clock.replace(tzinfo=None), tzinfo=zone)


@dataclass(frozen=True, slots=True)
class Detection:
    """One confirmed detection, from REST or SSE."""

    id: int
    detected_at: datetime
    scientific_name: str
    common_name: str
    begin_time: datetime | None = None
    end_time: datetime | None = None
    species_code: str | None = None
    confidence: float = 0.0
    has_clip: bool = False
    source: SourceInfo | None = None
    verified: str | None = None
    locked: bool = False
    is_new_species: bool = False
    days_since_first_seen: int | None = None
    is_new_this_year: bool | None = None
    is_new_this_season: bool | None = None
    days_this_year: int | None = None
    days_this_season: int | None = None
    current_season: str | None = None
    image: BirdImage | None = None

    @classmethod
    def from_dict(cls, payload: Any) -> Detection:
        what = "detection"
        data = _object(payload, what)
        confidence = _float(data.get("confidence"))
        return cls(
            id=_required(_int(data.get("id")), "id", what),
            detected_at=_required(_detected_at(data), "date/time", what),
            scientific_name=_required(
                _str(data.get("scientificName")), "scientificName", what
            ),
            common_name=_required(_str(data.get("commonName")), "commonName", what),
            begin_time=_datetime(data.get("beginTime")),
            end_time=_datetime(data.get("endTime")),
            species_code=_str(data.get("speciesCode")),
            confidence=_clamp(confidence, 0.0, 1.0) if confidence is not None else 0.0,
            has_clip=_str(data.get("clipName")) is not None,
            source=SourceInfo.from_dict(data.get("source")),
            verified=_str(data.get("verified")),
            locked=bool(_bool(data.get("locked"))),
            is_new_species=data.get("isNewSpecies") is True,
            days_since_first_seen=_int(data.get("daysSinceFirstSeen")),
            is_new_this_year=_bool(data.get("isNewThisYear")),
            is_new_this_season=_bool(data.get("isNewThisSeason")),
            days_this_year=_int(data.get("daysThisYear")),
            days_this_season=_int(data.get("daysThisSeason")),
            current_season=_str(data.get("currentSeason")),
            image=BirdImage.from_dict(data.get("birdImage")),
        )

    @classmethod
    def from_list(cls, payload: Any) -> tuple[Detection, ...]:
        return _parse_items(_array(payload, "detections"), cls.from_dict, "detection")


@dataclass(frozen=True, slots=True)
class PendingDetection:
    """One in-progress detection from the SSE ``pending`` list."""

    common_name: str
    scientific_name: str
    status: str
    first_detected: datetime
    last_updated: datetime
    source_name: str | None
    source_id: str | None
    hit_count: int

    @classmethod
    def from_dict(cls, payload: Any) -> PendingDetection:
        what = "pending detection"
        data = _object(payload, what)
        first = _required(_datetime(data.get("firstDetected")), "firstDetected", what)
        return cls(
            common_name=_required(_str(data.get("species")), "species", what),
            scientific_name=_required(
                _str(data.get("scientificName")), "scientificName", what
            ),
            status=_str(data.get("status")) or "unknown",
            first_detected=first,
            last_updated=_datetime(data.get("lastUpdated")) or first,
            source_name=_str(data.get("source")),
            source_id=_ident(data.get("sourceID")),
            hit_count=max(0, _int(data.get("hitCount")) or 0),
        )

    @classmethod
    def from_list(cls, payload: Any) -> tuple[PendingDetection, ...]:
        if payload is None:
            return ()
        return _parse_items(
            _array(payload, "pending"), cls.from_dict, "pending detection"
        )


@dataclass(frozen=True, slots=True)
class DetectionQuery:
    """Arguments of ``client.detections()``."""

    limit: int = 20
    offset: int = 0
    species: str | None = None
    source: str | None = None
    start_date: date | None = None
    end_date: date | None = None
    min_confidence: float | None = None

    def to_params(self) -> dict[str, str]:
        """Query parameters for ``GET /detections`` (never ``includeWeather``)."""
        params = {
            "numResults": str(max(1, self.limit)),
            "offset": str(max(0, self.offset)),
        }
        if self.species:
            params["queryType"] = "species"
            params["species"] = self.species
        if self.source:
            params["source"] = self.source
        if self.start_date:
            params["start_date"] = self.start_date.isoformat()
        if self.end_date:
            params["end_date"] = self.end_date.isoformat()
        if self.min_confidence is not None:
            percent = round(_clamp(self.min_confidence, 0.0, 1.0) * 100)
            params["confidence"] = f">={percent}"
        return params


@dataclass(frozen=True, slots=True)
class DetectionPage:
    """One page of ``GET /detections``."""

    items: tuple[Detection, ...]
    total: int
    limit: int
    offset: int

    @classmethod
    def from_dict(cls, payload: Any) -> DetectionPage:
        data = _object(payload, "detections")
        raw = data.get("data")
        items = Detection.from_list(raw) if raw is not None else ()
        return cls(
            items=items,
            total=max(_int(data.get("total")) or 0, 0)
            if "total" in data
            else len(items),
            limit=_int(data.get("limit")) or len(items),
            offset=max(_int(data.get("offset")) or 0, 0),
        )


# --- analytics ---------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class DailySpecies:
    """One row of ``GET /analytics/species/daily``."""

    scientific_name: str
    common_name: str
    species_code: str | None
    count: int
    hourly_counts: tuple[int, ...]
    max_confidence: float | None
    first_heard: time | None
    latest_heard: time | None
    in_new_window: bool
    days_since_first_seen: int | None

    @property
    def first_seen_today(self) -> bool:
        return self.in_new_window and not self.days_since_first_seen

    @classmethod
    def from_dict(cls, payload: Any) -> DailySpecies:
        what = "daily species"
        data = _object(payload, what)
        raw_hours = data.get("hourly_counts")
        hours = [
            max(0, _int(v) or 0)
            for v in (raw_hours if isinstance(raw_hours, list) else [])
        ][:HOURS_PER_DAY]
        hours.extend([0] * (HOURS_PER_DAY - len(hours)))
        return cls(
            scientific_name=_required(
                _str(data.get("scientific_name")), "scientific_name", what
            ),
            common_name=_required(_str(data.get("common_name")), "common_name", what),
            species_code=_str(data.get("species_code")),
            count=max(0, _int(data.get("count")) or 0),
            hourly_counts=tuple(hours),
            max_confidence=_float(data.get("max_confidence")),
            first_heard=_time(data.get("first_heard")),
            latest_heard=_time(data.get("latest_heard")),
            in_new_window=data.get("is_new_species") is True,
            days_since_first_seen=_int(data.get("days_since_first_seen")),
        )

    @classmethod
    def from_list(cls, payload: Any) -> tuple[DailySpecies, ...]:
        return _parse_items(
            _array(payload, "species/daily"), cls.from_dict, "daily species"
        )


@dataclass(frozen=True, slots=True)
class SpeciesSummary:
    """One row of ``GET /analytics/species/summary``."""

    scientific_name: str
    common_name: str
    species_code: str | None
    count: int
    first_heard: datetime | None
    last_heard: datetime | None
    avg_confidence: float | None
    max_confidence: float | None

    @classmethod
    def from_dict(cls, payload: Any) -> SpeciesSummary:
        what = "species summary"
        data = _object(payload, what)
        return cls(
            scientific_name=_required(
                _str(data.get("scientific_name")), "scientific_name", what
            ),
            common_name=_required(_str(data.get("common_name")), "common_name", what),
            species_code=_str(data.get("species_code")),
            count=max(0, _int(data.get("count")) or 0),
            first_heard=_datetime(data.get("first_heard")),
            last_heard=_datetime(data.get("last_heard")),
            avg_confidence=_float(data.get("avg_confidence")),
            max_confidence=_float(data.get("max_confidence")),
        )

    @classmethod
    def from_list(cls, payload: Any) -> tuple[SpeciesSummary, ...]:
        return _parse_items(
            _array(payload, "species/summary"), cls.from_dict, "species summary"
        )


@dataclass(frozen=True, slots=True)
class SourceCount:
    """One row of ``GET /analytics/sources``; names can repeat across ids."""

    analytics_id: str
    name: str
    count: int

    @classmethod
    def from_dict(cls, payload: Any) -> SourceCount:
        what = "source count"
        data = _object(payload, what)
        ident = _required(_ident(data.get("id")), "id", what)
        return cls(
            analytics_id=ident,
            name=_str(data.get("name")) or ident,
            count=max(0, _int(data.get("count")) or 0),
        )

    @classmethod
    def from_payload(cls, payload: Any) -> tuple[SourceCount, ...]:
        return _parse_items(
            _wrapped_array(payload, "sources", "analytics/sources"),
            cls.from_dict,
            "source count",
        )


@dataclass(frozen=True, slots=True)
class DailyCount:
    """One day of ``GET /analytics/time/daily``."""

    date: date
    count: int

    @classmethod
    def from_dict(cls, payload: Any) -> DailyCount:
        what = "daily count"
        data = _object(payload, what)
        return cls(
            date=_required(_date(data.get("date")), "date", what),
            count=max(0, _int(data.get("count")) or 0),
        )

    @classmethod
    def from_payload(cls, payload: Any) -> tuple[DailyCount, ...]:
        return _parse_items(
            _wrapped_array(payload, "data", "analytics/time/daily"),
            cls.from_dict,
            "daily count",
        )


@dataclass(frozen=True, slots=True)
class SunTimes:
    """``GET /analytics/sun``; times are minutes after local midnight."""

    date: date
    civil_dawn: int
    sunrise: int
    sunset: int
    civil_dusk: int

    @classmethod
    def from_dict(cls, payload: Any) -> SunTimes | None:
        """``None`` when the server has no sun times for the day."""
        data = _object(payload, "analytics/sun")
        if _bool(data.get("available")) is False:
            return None
        day = _date(data.get("date"))
        values = [
            _int(data.get(key))
            for key in ("civilDawn", "sunrise", "sunset", "civilDusk")
        ]
        if day is None:
            return None
        dawn, rise, set_, dusk = values
        if dawn is None or rise is None or set_ is None or dusk is None:
            return None
        return cls(
            date=day, civil_dawn=dawn, sunrise=rise, sunset=set_, civil_dusk=dusk
        )


# --- sources and audio levels ------------------------------------------------------


@dataclass(frozen=True, slots=True)
class AudioSource:
    """One entry of ``system/audio/sources`` or ``streams/sources``."""

    registry_id: str
    name: str
    type: str

    @classmethod
    def from_dict(cls, payload: Any) -> AudioSource:
        what = "audio source"
        data = _object(payload, what)
        ident = _required(_ident(data.get("id")), "id", what)
        return cls(
            registry_id=ident,
            name=_str(data.get("name")) or ident,
            type=_str(data.get("type")) or "unknown",
        )

    @classmethod
    def from_payload(cls, payload: Any) -> tuple[AudioSource, ...]:
        return _parse_items(
            _wrapped_array(payload, "sources", "audio sources"),
            cls.from_dict,
            "audio source",
        )


@dataclass(frozen=True, slots=True)
class AudioLevelSample:
    """One source's entry in an audio-level frame."""

    registry_id: str
    name: str | None
    level: int
    clipping: bool

    @classmethod
    def from_dict(cls, payload: Any, key: str | None = None) -> AudioLevelSample:
        what = "audio level"
        data = _object(payload, what)
        level = _float(data.get("level"))
        return cls(
            registry_id=_required(
                _str(key) or _ident(data.get("source")), "source", what
            ),
            name=_str(data.get("name")),
            level=round(_clamp(level, 0.0, 100.0)) if level is not None else 0,
            clipping=bool(_bool(data.get("clipping"))),
        )

    @classmethod
    def from_frame(cls, payload: Any) -> AudioLevelFrame:
        """The samples of one ``audio-level`` message."""
        data = _object(payload, "audio-level")
        levels = data.get("levels")
        if not isinstance(levels, Mapping):
            return ()
        samples: list[AudioLevelSample] = []
        for key, value in levels.items():
            try:
                samples.append(cls.from_dict(value, key))
            except BirdNetGoParseError as err:
                _LOGGER.debug("Skipping audio level entry: %s", err)
        return tuple(samples)


# --- stream events -----------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class StreamConnected:
    """The detection stream's ``connected`` event."""


@dataclass(frozen=True, slots=True)
class StreamHeartbeat:
    """A ``heartbeat`` event or an SSE comment line."""


@dataclass(frozen=True, slots=True)
class StreamDetection:
    """A ``detection`` event."""

    detection: Detection


@dataclass(frozen=True, slots=True)
class StreamPending:
    """A ``pending`` event: the full current list of in-progress detections."""

    items: tuple[PendingDetection, ...]


type DetectionStreamEvent = (
    StreamConnected | StreamHeartbeat | StreamDetection | StreamPending
)
type AudioLevelFrame = tuple[AudioLevelSample, ...]


# --- media -------------------------------------------------------------------------


class MediaKind(StrEnum):
    """What ``client.media()`` fetches."""

    SPECIES_IMAGE = "species"
    SPECTROGRAM = "spectrogram"
    AUDIO = "audio"
