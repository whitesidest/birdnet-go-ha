"""Diagnostics (architecture.md §14).

Diagnostics files get attached to public bug reports, so the output is built
field by field: nothing is included because it happens to be on an object.
Config entry data and options, which other modules define, are additionally
run through ``async_redact_data``.
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import datetime
from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_HOST, CONF_PASSWORD, CONF_URL
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .const import CONF_EXCLUDED_SOURCES
from .coordinator import BirdNetGoCoordinator, StreamStats
from .runtime import BirdNetGoConfigEntry
from .sources import SourceRegistry

# Credentials, and anything that locates the server or names a place.
TO_REDACT = {
    CONF_PASSWORD,
    CONF_HOST,
    CONF_URL,
    CONF_EXCLUDED_SOURCES,  # source keys are names of places around a home
    "base_path",
    "configuration_url",
    "cookie",
    "cookies",
    "csrf_token",
    "title",
    "token",
    "unique_id",
}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: BirdNetGoConfigEntry
) -> dict[str, Any]:
    """Diagnostics for one entry."""
    result: dict[str, Any] = {
        "entry": async_redact_data(
            {
                "data": dict(entry.data),
                "options": dict(entry.options),
                "title": entry.title,
                "version": entry.version,
                "minor_version": entry.minor_version,
                "unique_id": entry.unique_id,
            },
            TO_REDACT,
        )
    }
    if entry.state is not ConfigEntryState.LOADED:
        # Downloadable while setup is failing; there is no runtime then.
        return result

    runtime = entry.runtime_data
    access = runtime.client.access
    coordinator = runtime.coordinator
    result["access"] = {
        "mode": access.mode.value,
        "security_enabled": access.security_enabled,
        "private_mode": access.private_mode,
        "via_bypass": access.via_bypass,
    }
    result["server"] = _server(coordinator)
    result["coordinator"] = _coordinator(coordinator)
    result["streams"] = {
        "detection": _stream(coordinator.detection_stream),
        "audio": _stream(coordinator.audio_stream),
    }
    result["sources"] = _sources(runtime.sources, coordinator)
    return result


def _isoformat(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _server(coordinator: BirdNetGoCoordinator) -> dict[str, Any]:
    health = coordinator.data.health
    return {
        "version": health.version,
        "build_date": _isoformat(health.build_date),
        "status": health.status,
        "database_status": health.database_status,
        "uptime_seconds": health.uptime_seconds,
        "cpu_percent": health.cpu_percent,
        "memory_used_percent": health.memory_used_percent,
        "memory_used_mb": health.memory_used_mb,
        "memory_total_mb": health.memory_total_mb,
        "disk_used_percent": health.disk_used_percent,
        "disk_free_gb": health.disk_free_gb,
        "disk_total_gb": health.disk_total_gb,
    }


def _coordinator(coordinator: BirdNetGoCoordinator) -> dict[str, Any]:
    data = coordinator.data
    runs = asdict(coordinator.tier_runs)
    extra = runs.pop("extra")
    error = coordinator.last_exception
    return {
        "last_update_success": coordinator.last_update_success,
        # The type only: messages can quote the server's address.
        "last_exception": type(error).__name__ if error else None,
        "last_run": {
            tier: _isoformat(when) for tier, when in {**runs, **extra}.items()
        },
        "counts": {
            "species_today": data.species_today_count,
            "species_week": data.species_week_count,
            "species_total": data.species_total,
            "detections_today": data.detections_today,
            "detections_week": data.detections_week,
            "recent": len(coordinator.recent),
            "pending": len(coordinator.pending),
        },
    }


def _stream(stats: StreamStats) -> dict[str, Any]:
    age = (
        None
        if stats.last_event is None
        else round((dt_util.utcnow() - stats.last_event).total_seconds())
    )
    return {
        "connected": stats.connected,
        "reconnects": stats.reconnects,
        "seconds_since_last_event": age,
    }


def _sources(
    registry: SourceRegistry, coordinator: BirdNetGoCoordinator
) -> list[dict[str, Any]]:
    """Sources by position in key order; never by name, key or alias."""
    aliases = registry.counts_by_kind()
    return [
        {
            "index": f"source_{index}",
            "type": source.type,
            "present": source.present,
            "last_seen": source.last_seen.isoformat() if source.last_seen else None,
            "aliases": dict(aliases[source.key]),
            "has_detection": source.key in coordinator.last_by_source,
            "excluded": source.key in registry.excluded,
        }
        for index, source in enumerate(registry, start=1)
    ]
