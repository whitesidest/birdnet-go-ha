"""Response services (architecture.md §12).

Three read-only services, all ``SupportsResponse.ONLY``, registered in
``async_setup`` so they exist even when no entry is loaded. Responses are
flat and template-friendly and contain no media paths.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Coroutine
from datetime import date, time
from typing import Any, cast

from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import config_validation as cv
import voluptuous as vol

from .api.errors import BirdNetGoError
from .api.models import DetectionQuery
from .const import DOMAIN
from .runtime import BirdNetGoConfigEntry
from .sources import Source
from .websocket_api import (
    ERR_ENTRY_REQUIRED,
    ERR_NOT_FOUND,
    EntryLookupError,
    Serializer,
    async_detections,
    async_species_daily,
    async_species_summary,
    async_sun,
    effective_floor,
    resolve_entry,
)

SERVICE_GET_DETECTIONS = "get_detections"
SERVICE_GET_DAILY_SUMMARY = "get_daily_summary"
SERVICE_GET_SPECIES_SUMMARY = "get_species_summary"

ATTR_CONFIG_ENTRY_ID = "config_entry_id"

_LOOKUP_KEYS = {
    ERR_ENTRY_REQUIRED: "entry_required",
    ERR_NOT_FOUND: "entry_not_found",
}

ENTRY_FIELD = {vol.Optional(ATTR_CONFIG_ENTRY_ID): cv.string}
DATE_FIELDS = {
    vol.Optional("start_date"): cv.date,
    vol.Optional("end_date"): cv.date,
}

GET_DETECTIONS_SCHEMA = vol.Schema(
    {
        **ENTRY_FIELD,
        vol.Optional("limit", default=20): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=100)
        ),
        vol.Optional("offset", default=0): vol.All(vol.Coerce(int), vol.Range(min=0)),
        vol.Optional("species"): vol.All(cv.string, vol.Length(min=1, max=200)),
        vol.Optional("source"): vol.All(cv.string, vol.Length(min=1, max=200)),
        **DATE_FIELDS,
        vol.Optional("min_confidence"): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=1)
        ),
    }
)
GET_DAILY_SUMMARY_SCHEMA = vol.Schema({**ENTRY_FIELD, vol.Optional("date"): cv.date})
GET_SPECIES_SUMMARY_SCHEMA = vol.Schema(
    {
        **ENTRY_FIELD,
        **DATE_FIELDS,
        vol.Optional("limit", default=100): vol.All(
            vol.Coerce(int), vol.Range(min=1, max=500)
        ),
    }
)


def _entry(hass: HomeAssistant, call: ServiceCall) -> BirdNetGoConfigEntry:
    try:
        return resolve_entry(hass, call.data.get(ATTR_CONFIG_ENTRY_ID))
    except EntryLookupError as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key=_LOOKUP_KEYS.get(err.code, "entry_not_loaded"),
        ) from err


def _dates(call: ServiceCall) -> tuple[date | None, date | None]:
    start: date | None = call.data.get("start_date")
    end: date | None = call.data.get("end_date")
    if (start is None) != (end is None) or (start and end and start > end):
        raise ServiceValidationError(
            translation_domain=DOMAIN, translation_key="invalid_date_range"
        )
    return start, end


def _source(entry: BirdNetGoConfigEntry, text: str) -> Source:
    """A source by key or display name."""
    registry = entry.runtime_data.sources
    if registry.guest:
        raise ServiceValidationError(
            translation_domain=DOMAIN, translation_key="source_not_supported"
        )
    source = registry.get(text) or registry.resolve_name(text)
    if source is None:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="unknown_source",
            translation_placeholders={"source": text},
        )
    return source


def _hhmm(minutes: int | None) -> str | None:
    if minutes is None or not 0 <= minutes < 24 * 60:
        return None
    return time(minutes // 60, minutes % 60).strftime("%H:%M")


type Handler = Callable[[HomeAssistant, ServiceCall], Awaitable[dict[str, Any]]]


def _guarded(
    func: Handler,
) -> Callable[[ServiceCall], Coroutine[Any, Any, ServiceResponse]]:
    """Bind ``hass`` and turn client errors into ``server_unavailable``."""

    async def handle(call: ServiceCall) -> ServiceResponse:
        try:
            return cast(ServiceResponse, await func(call.hass, call))
        except BirdNetGoError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN,
                translation_key="server_unavailable",
                translation_placeholders={"error": str(err)},
            ) from err

    return handle


async def _get_detections(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    """§12.1."""
    entry = _entry(hass, call)
    start, end = _dates(call)
    source = _source(entry, call.data["source"]) if "source" in call.data else None
    floor = effective_floor(entry, call.data.get("min_confidence"))
    limit, offset = call.data["limit"], call.data["offset"]
    page = await async_detections(
        entry,
        DetectionQuery(
            limit=limit,
            offset=offset,
            species=call.data.get("species"),
            source=source.name if source else None,
            start_date=start,
            end_date=end,
            min_confidence=floor or None,
        ),
    )
    registry = entry.runtime_data.sources
    detections: list[dict[str, Any]] = []
    for detection in page.items:
        found = registry.resolve(detection.source)
        detections.append(
            {
                "id": detection.id,
                "detected_at": detection.detected_at.isoformat(),
                "common_name": detection.common_name,
                "scientific_name": detection.scientific_name,
                "species_code": detection.species_code,
                "confidence": detection.confidence,
                "source": found.name if found else None,
                "source_key": found.key if found else None,
                "verified": detection.verified,
                "locked": detection.locked,
                "is_new_species": detection.is_new_species,
                "days_since_first_seen": detection.days_since_first_seen or None,
            }
        )
    return {
        "detections": detections,
        "total": page.total,
        "limit": limit,
        "offset": offset,
    }


async def _get_daily_summary(hass: HomeAssistant, call: ServiceCall) -> dict[str, Any]:
    """§12.2."""
    entry = _entry(hass, call)
    ser = Serializer.for_entry(entry)
    day: date = call.data.get("date") or ser.today
    rows = await async_species_daily(hass, entry, day)
    sun = await async_sun(hass, entry, day)
    hourly = [0] * 24
    species: list[dict[str, Any]] = []
    for row in rows:
        for hour, count in enumerate(row.hourly_counts[:24]):
            hourly[hour] += count
        stats = ser.daily_stats(row, day)
        species.append(
            {
                "common_name": row.common_name,
                "scientific_name": row.scientific_name,
                "species_code": row.species_code,
                "count": row.count,
                "max_confidence": row.max_confidence,
                "first_heard": stats["first_heard"],
                "last_heard": stats["last_heard"],
                "hourly_counts": stats["hourly_counts"],
                "is_new": stats["is_new"],
            }
        )
    return {
        "date": day.isoformat(),
        "detections": sum(r.count for r in rows),
        "species_count": len(rows),
        "hourly_counts": hourly,
        "sunrise": _hhmm(sun.sunrise) if sun else None,
        "sunset": _hhmm(sun.sunset) if sun else None,
        "species": species,
    }


async def _get_species_summary(
    hass: HomeAssistant, call: ServiceCall
) -> dict[str, Any]:
    """§12.3."""
    entry = _entry(hass, call)
    start, end = _dates(call)
    rows = await async_species_summary(hass, entry, start, end)
    limit: int = call.data["limit"]
    return {
        "start_date": start.isoformat() if start else None,
        "end_date": end.isoformat() if end else None,
        "species_count": len(rows),
        "detections": sum(r.count for r in rows),
        "species": [
            {
                "common_name": r.common_name,
                "scientific_name": r.scientific_name,
                "species_code": r.species_code,
                "count": r.count,
                "avg_confidence": r.avg_confidence,
                "max_confidence": r.max_confidence,
                "first_heard": r.first_heard.isoformat() if r.first_heard else None,
                "last_heard": r.last_heard.isoformat() if r.last_heard else None,
            }
            for r in rows[:limit]
        ],
    }


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Register the services."""
    for name, handler, schema in (
        (SERVICE_GET_DETECTIONS, _get_detections, GET_DETECTIONS_SCHEMA),
        (SERVICE_GET_DAILY_SUMMARY, _get_daily_summary, GET_DAILY_SUMMARY_SCHEMA),
        (SERVICE_GET_SPECIES_SUMMARY, _get_species_summary, GET_SPECIES_SUMMARY_SCHEMA),
    ):
        hass.services.async_register(
            DOMAIN,
            name,
            _guarded(handler),
            schema=schema,
            supports_response=SupportsResponse.ONLY,
        )
