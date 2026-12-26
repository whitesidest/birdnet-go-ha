"""Repair issues (architecture.md §13).

None of the issues is fixable in place, so there is no repair flow. A wrong
password is not an issue either: Home Assistant's reauthentication prompt
covers it.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING
from weakref import WeakSet

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir

from .api import AccessMode, BirdNetGoAuthUnsupportedError
from .const import DOMAIN, MIN_SUPPORTED_BUILD

if TYPE_CHECKING:
    from .coordinator import BirdNetGoCoordinator
    from .runtime import BirdNetGoConfigEntry

ISSUE_GUEST_MODE = "guest_mode"
ISSUE_UNSUPPORTED_VERSION = "unsupported_version"
ISSUE_AUTH_UNSUPPORTED = "auth_unsupported"
ISSUES = (ISSUE_GUEST_MODE, ISSUE_UNSUPPORTED_VERSION, ISSUE_AUTH_UNSUPPORTED)

# Coordinators already listened to, so repeated updates subscribe only once.
_watched: WeakSet[BirdNetGoCoordinator] = WeakSet()


def issue_id(issue: str, entry_id: str) -> str:
    """The issue id of one entry."""
    return f"{issue}_{entry_id}"


@callback
def async_update_issues(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None:
    """Create or clear the entry's issues from its current state.

    Setup calls this once. It then follows the coordinator, so a server that is
    upgraded (or a sign-in that stops being possible) while the entry is loaded
    is noticed. A change of access mode reloads the entry, which ends up here
    again.
    """
    # The entry has set up, so signing in works.
    _async_delete(hass, ISSUE_AUTH_UNSUPPORTED, entry.entry_id)
    _async_apply(hass, entry)

    coordinator = entry.runtime_data.coordinator
    if coordinator in _watched:
        return
    _watched.add(coordinator)

    @callback
    def _async_coordinator_updated() -> None:
        if coordinator.last_update_success:
            _async_delete(hass, ISSUE_AUTH_UNSUPPORTED, entry.entry_id)
        elif isinstance(
            getattr(coordinator.last_exception, "__cause__", None),
            BirdNetGoAuthUnsupportedError,
        ):
            async_create_auth_unsupported_issue(hass, entry)
        _async_apply(hass, entry)

    entry.async_on_unload(coordinator.async_add_listener(_async_coordinator_updated))


@callback
def async_delete_issues(hass: HomeAssistant, entry_id: str) -> None:
    """Delete every issue of an entry."""
    for issue in ISSUES:
        _async_delete(hass, issue, entry_id)


@callback
def async_create_auth_unsupported_issue(
    hass: HomeAssistant, entry: ConfigEntry
) -> None:
    """Setup's error path for ``BirdNetGoAuthUnsupportedError``; no runtime exists.

    Added by B2 beyond the §2.4 list so B7 needs no edit to ``__init__.py``.
    """
    _async_create(hass, entry, ISSUE_AUTH_UNSUPPORTED, ir.IssueSeverity.ERROR)


@callback
def _async_apply(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None:
    """The issues that follow from a loaded entry's state."""
    runtime = entry.runtime_data

    if runtime.client.access.mode is AccessMode.GUEST:
        _async_create(hass, entry, ISSUE_GUEST_MODE, ir.IssueSeverity.WARNING)
    else:
        _async_delete(hass, ISSUE_GUEST_MODE, entry.entry_id)

    version = runtime.coordinator.data.health.version
    if version is not None and _is_unsupported(version):
        _async_create(
            hass,
            entry,
            ISSUE_UNSUPPORTED_VERSION,
            ir.IssueSeverity.WARNING,
            {"version": version, "min_version": MIN_SUPPORTED_BUILD},
        )
    else:
        _async_delete(hass, ISSUE_UNSUPPORTED_VERSION, entry.entry_id)


def _is_unsupported(version: str) -> bool:
    """Only build dates can be compared; tags and development builds pass."""
    return (
        re.fullmatch(r"[0-9]{8}", version) is not None and version < MIN_SUPPORTED_BUILD
    )


@callback
def _async_create(
    hass: HomeAssistant,
    entry: ConfigEntry,
    issue: str,
    severity: ir.IssueSeverity,
    placeholders: dict[str, str] | None = None,
) -> None:
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id(issue, entry.entry_id),
        is_fixable=False,
        is_persistent=False,
        severity=severity,
        translation_key=issue,
        translation_placeholders={"title": entry.title, **(placeholders or {})},
    )


@callback
def _async_delete(hass: HomeAssistant, issue: str, entry_id: str) -> None:
    ir.async_delete_issue(hass, DOMAIN, issue_id(issue, entry_id))
