"""Polling tiers, push state and the new-species rule (architecture.md §7).

Detections arrive on the SSE stream and reach listeners immediately; polling
only refreshes aggregates and server health. Each refresh runs the tiers that
are due:

- fast (every refresh): today's species and per-source counts;
- health (at most every 60 s);
- slow (every 30 min, first refresh, server date change, new species): the
  week and all-time summaries, daily counts, sun times, the source listing and
  the guest re-probe;
- backfill (first refresh, after each detection-stream reconnect).
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict, deque
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
import logging
from typing import TYPE_CHECKING, Any

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .api import (
    AccessMode,
    AccessState,
    AudioLevelFrame,
    BirdImage,
    BirdNetGoAuthError,
    BirdNetGoClient,
    BirdNetGoError,
    DailyCount,
    DailySpecies,
    Detection,
    DetectionStreamEvent,
    Health,
    PendingDetection,
    ReconnectingStream,
    SpeciesSummary,
    StreamDetection,
    StreamPending,
    SunTimes,
)
from .const import (
    BACKFILL_LIMIT,
    CONF_AUDIO_LEVEL_INTERVAL,
    CONF_MIN_CONFIDENCE,
    DEFAULT_AUDIO_LEVEL_INTERVAL,
    DEFAULT_MIN_CONFIDENCE,
    DOMAIN,
    EVENT_DETECTION,
    EVENT_NEW_SPECIES,
    HEALTH_MIN_INTERVAL,
    LIVE_LEVELS_INTERVAL,
    RECENT_MAX,
    REFRESH_COOLDOWN,
    SCAN_INTERVAL,
    SIGNAL_AUDIO_LEVEL,
    SIGNAL_DETECTION,
    SIGNAL_PENDING,
    SIGNAL_STREAM_STATE,
    SLOW_TIER_INTERVAL,
    STREAM_BACKOFF_MAX,
    STREAM_BACKOFF_MIN,
)
from .sources import SourceRegistry

if TYPE_CHECKING:
    from .runtime import BirdNetGoConfigEntry

_LOGGER = logging.getLogger(__name__)

SEEN_IDS_MAX = 256
IMAGE_CREDITS_MAX = 500
STARTED_AT_TOLERANCE = timedelta(seconds=60)
SESSION_CHECK_INTERVAL = timedelta(seconds=60)
WEEK_DAYS = 7

type LiveLevelsCallback = Callable[[Mapping[str, AudioLevel]], None]


@dataclass(frozen=True, slots=True)
class AudioLevel:
    """Peak level and latched clipping over one window."""

    level: int
    clipping: bool


@dataclass(frozen=True, slots=True)
class CoordinatorData:
    """Polled state (§7.2). Push state lives on the coordinator."""

    health: Health
    server_date: date
    started_at: datetime | None
    species_today: tuple[DailySpecies, ...]  # count > 0, most first
    species_week: tuple[SpeciesSummary, ...]  # count > 0
    species_all: tuple[SpeciesSummary, ...]
    daily_counts: tuple[DailyCount, ...]  # 7 days, oldest first, zero-filled
    source_counts_today: Mapping[str, int]  # source key -> detections
    sun: SunTimes | None

    @property
    def detections_today(self) -> int:
        return sum(s.count for s in self.species_today)

    @property
    def species_today_count(self) -> int:
        return len(self.species_today)

    @property
    def detections_week(self) -> int:
        return sum(d.count for d in self.daily_counts)

    @property
    def species_week_count(self) -> int:
        return len(self.species_week)

    @property
    def species_total(self) -> int:
        return len(self.species_all)

    @property
    def hourly_today(self) -> tuple[int, ...]:
        totals = [0] * 24
        for species in self.species_today:
            for hour, count in enumerate(species.hourly_counts[:24]):
                totals[hour] += count
        return tuple(totals)

    @property
    def top_species_today(self) -> DailySpecies | None:
        return self.species_today[0] if self.species_today else None

    @property
    def new_species_today(self) -> tuple[DailySpecies, ...]:
        return tuple(s for s in self.species_today if s.first_seen_today)

    @property
    def last_new_species(self) -> SpeciesSummary | None:
        dated = [s for s in self.species_all if s.first_heard is not None]
        return (
            max(dated, key=lambda s: s.first_heard or datetime.min) if dated else None
        )

    @property
    def first_seen(self) -> Mapping[str, datetime | None]:
        return {s.scientific_name: s.first_heard for s in self.species_all}


@dataclass(slots=True)
class _Window:
    level: int = 0
    clipping: bool = False

    def add(self, level: int, clipping: bool) -> None:
        if level > self.level:
            self.level = level
        if clipping:
            self.clipping = True


@dataclass(slots=True)
class StreamStats:
    """Per-stream counters for diagnostics (§14)."""

    connected: bool | None = None
    connects: int = 0
    reconnects: int = 0
    last_event: datetime | None = None
    last_error: str | None = None


@dataclass(slots=True)
class TierRuns:
    fast: datetime | None = None
    health: datetime | None = None
    slow: datetime | None = None
    backfill: datetime | None = None
    extra: dict[str, datetime] = field(default_factory=dict)


def _zero_filled(rows: tuple[DailyCount, ...], end: date) -> tuple[DailyCount, ...]:
    by_day = {row.date: row.count for row in rows}
    days = [end - timedelta(days=offset) for offset in range(WEEK_DAYS - 1, -1, -1)]
    return tuple(DailyCount(date=day, count=by_day.get(day, 0)) for day in days)


class BirdNetGoCoordinator(DataUpdateCoordinator[CoordinatorData]):
    """Polls BirdNET-Go and holds the state its streams push."""

    config_entry: BirdNetGoConfigEntry

    def __init__(
        self,
        hass: HomeAssistant,
        entry: BirdNetGoConfigEntry,
        client: BirdNetGoClient,
        registry: SourceRegistry,
    ) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=SCAN_INTERVAL,
            request_refresh_debouncer=Debouncer(
                hass, _LOGGER, cooldown=REFRESH_COOLDOWN, immediate=False
            ),
        )
        self.client = client
        self.registry = registry
        options = entry.options
        self.min_confidence = float(
            options.get(
                CONF_MIN_CONFIDENCE,
                # Legacy, remove with B3: v1 entries could store it in data.
                entry.data.get(CONF_MIN_CONFIDENCE, DEFAULT_MIN_CONFIDENCE),
            )
        )
        self.audio_level_interval = int(
            options.get(CONF_AUDIO_LEVEL_INTERVAL, DEFAULT_AUDIO_LEVEL_INTERVAL)
        )

        # Push state (§7.3).
        self.latest: Detection | None = None
        self.recent: deque[Detection] = deque(maxlen=RECENT_MAX)
        self.last_by_source: dict[str, Detection] = {}
        self.pending: tuple[PendingDetection, ...] = ()
        self.audio_levels: dict[str, AudioLevel] = {}
        self.stream_connected = False
        self.audio_stream_connected: bool | None = None
        self.image_credits: OrderedDict[str, BirdImage] = OrderedDict()

        self.detection_stream = StreamStats()
        self.audio_stream = StreamStats()
        self.tier_runs = TierRuns()

        self._access: AccessState | None = None
        self._seen_ids: OrderedDict[int, None] = OrderedDict()
        self._announced: set[str] = set()
        self._announced_date: date | None = None
        self._first_refresh_done = False
        self._slow_due = True
        self._backfill_due = True
        self._health: Health | None = None
        self._started_at: datetime | None = None
        self._species_today: tuple[DailySpecies, ...] = ()
        self._species_week: tuple[SpeciesSummary, ...] = ()
        self._species_all: tuple[SpeciesSummary, ...] = ()
        self._daily_counts: tuple[DailyCount, ...] = ()
        self._source_counts: dict[str, int] = {}
        self._sun: SunTimes | None = None
        self._last_session_check: datetime | None = None

        self._entity_windows: dict[str, _Window] = {}
        self._live_windows: dict[str, _Window] = {}
        self._live_callbacks: list[LiveLevelsCallback] = []
        self._unsub_live: CALLBACK_TYPE | None = None
        self._unsub_flush: CALLBACK_TYPE | None = None
        self._stream_tasks: list[asyncio.Task[None]] = []
        self._reload_scheduled = False

        entry.async_on_unload(self._async_stop_timers)

    # --- access ------------------------------------------------------------------

    @property
    def access(self) -> AccessState:
        return self.client.access

    @property
    def guest(self) -> bool:
        return self.client.access.mode is AccessMode.GUEST

    @callback
    def _check_access(self) -> None:
        """React to a reconnect the client did on its own (§3.3)."""
        current = self.client.access
        previous, self._access = self._access, current
        self.registry.set_guest(current.mode is AccessMode.GUEST)
        if previous is None or previous is current:
            return
        if previous.mode is not current.mode:
            _LOGGER.info(
                "Access mode changed from %s to %s; reloading",
                previous.mode,
                current.mode,
            )
            self._schedule_reload()
            return
        # Same mode, new session: reopen the streams so they carry it.
        _LOGGER.debug("Signed in again; reopening streams")
        self._backfill_due = True
        self.async_restart_streams()

    @callback
    def _schedule_reload(self) -> None:
        if not self._reload_scheduled:
            self._reload_scheduled = True
            self.hass.config_entries.async_schedule_reload(self.config_entry.entry_id)

    # --- dates -------------------------------------------------------------------

    def current_server_date(self) -> date:
        """The server's date: utcnow plus the offset of ``health.timestamp``."""
        offset = self._health.utc_offset if self._health else None
        if offset is None:
            return dt_util.now().date()
        return (dt_util.utcnow() + offset).date()

    @callback
    def _roll_date(self, today: date) -> bool:
        """Clear the announced set when the server date changes."""
        if self._announced_date == today:
            return False
        changed = self._announced_date is not None
        self._announced_date = today
        self._announced.clear()
        if changed:
            self._slow_due = True
        return changed

    # --- polling -----------------------------------------------------------------

    async def _async_update_data(self) -> CoordinatorData:
        if self._access is None:
            self._check_access()
        now = dt_util.utcnow()
        privileged = self.client.access.privileged

        try:
            if (
                self._health is None
                or self.tier_runs.health is None
                or now - self.tier_runs.health >= HEALTH_MIN_INTERVAL
            ):
                health = await self.client.health()
                self._set_health(health)
                self.tier_runs.health = now
            assert self._health is not None

            today = self.current_server_date()
            self._roll_date(today)
            species_today = await self.client.species_daily(today)
        except BirdNetGoAuthError as err:
            raise self._auth_failed(err) from err
        except BirdNetGoError as err:
            raise UpdateFailed(str(err)) from err

        self._species_today = tuple(
            sorted(
                (s for s in species_today if s.count > 0),
                key=lambda s: s.count,
                reverse=True,
            )
        )
        if not self._first_refresh_done:
            # A restart must never re-announce a species already heard today.
            self._announced.update(s.scientific_name for s in self._species_today)
        self.tier_runs.fast = now

        count_rows = None
        if privileged:
            count_rows = await self._optional(
                "source counts", self.client.source_counts(today, today)
            )
        else:
            self._source_counts = {}

        if (
            self._slow_due
            or self.tier_runs.slow is None
            or now - self.tier_runs.slow >= SLOW_TIER_INTERVAL
        ):
            await self._async_slow_tier(today)
            self.tier_runs.slow = now
            self._slow_due = False

        if count_rows is not None:
            # After the slow tier, so the first refresh's listing has named
            # the sources the analytics rows are matched against.
            self._source_counts = self.registry.sum_counts(count_rows)

        if self._backfill_due:
            await self._async_backfill()
            self.tier_runs.backfill = now
            self._backfill_due = False

        self._check_access()
        self._first_refresh_done = True
        return CoordinatorData(
            health=self._health,
            server_date=today,
            started_at=self._started_at,
            species_today=self._species_today,
            species_week=self._species_week,
            species_all=self._species_all,
            daily_counts=self._daily_counts or _zero_filled((), today),
            source_counts_today=dict(self._source_counts),
            sun=self._sun,
        )

    async def _optional[T](self, what: str, request: Awaitable[T]) -> T | None:
        """A request whose failure keeps the previous value (§7.2)."""
        try:
            result: T = await request
        except BirdNetGoAuthError as err:
            if self._access_mode_changed():
                _LOGGER.debug("Fetching %s failed after a mode change: %s", what, err)
                self._check_access()
                return None
            raise ConfigEntryAuthFailed(str(err)) from err
        except BirdNetGoError as err:
            _LOGGER.debug("Fetching %s failed: %s", what, err)
            return None
        return result

    def _access_mode_changed(self) -> bool:
        """The client reconnected into a different access mode."""
        return self._access is not None and (
            self.client.access.mode is not self._access.mode
        )

    def _auth_failed(self, err: BirdNetGoAuthError) -> Exception:
        """Reauth, unless the server merely changed mode (then reload)."""
        if self._access_mode_changed():
            self._check_access()
            return UpdateFailed(f"access mode changed: {err}")
        return ConfigEntryAuthFailed(str(err))

    def _set_health(self, health: Health) -> None:
        self._health = health
        started = health.started_at
        if started is None:
            return
        if (
            self._started_at is None
            or abs(started - self._started_at) > STARTED_AT_TOLERANCE
        ):
            self._started_at = started

    async def _async_slow_tier(self, today: date) -> None:
        week_start = today - timedelta(days=WEEK_DAYS - 1)
        week = await self._optional(
            "week summary", self.client.species_summary(week_start, today)
        )
        if week is not None:
            self._species_week = tuple(s for s in week if s.count > 0)
        all_time = await self._optional("summary", self.client.species_summary())
        if all_time is not None:
            self._species_all = tuple(all_time)
        daily = await self._optional(
            "daily counts", self.client.daily_counts(week_start, today)
        )
        if daily is not None:
            self._daily_counts = _zero_filled(daily, today)
        sun = await self._optional("sun", self.client.sun(today))
        if sun is not None or self._sun is None:
            self._sun = sun

        if self.client.access.privileged:
            # system/audio/sources needs a session, so in password mode this is
            # also the cheap session check: a 401 makes the client sign in
            # again, which _check_access() then notices.
            listing = await self._optional("sources", self.client.audio_sources())
            if listing is not None:
                self.registry.observe_listing(listing)
                self.registry.async_sync_devices()
        else:
            config = await self._optional("probe", self.client.async_probe())
            if config is not None and config.access_allowed:
                _LOGGER.info("The server now allows full access; reloading")
                self._schedule_reload()

    async def _async_backfill(self) -> None:
        rows = await self._optional(
            "recent detections", self.client.recent_detections(BACKFILL_LIMIT)
        )
        if rows is None:
            return
        self.fold_backfill(rows)

    # --- push: detections --------------------------------------------------------

    @callback
    def fold_backfill(self, rows: tuple[Detection, ...]) -> None:
        """Fill gaps without firing anything or overwriting newer pushes."""
        merged = {d.id: d for d in self.recent}
        anonymous = False
        for detection in rows:
            if detection.confidence < self.min_confidence:
                continue
            self._remember_id(detection.id)
            merged.setdefault(detection.id, detection)
            if detection.source is None or not detection.source.display_name:
                anonymous = True
            source = self.registry.observe_detection(detection.source)
            if source is not None:
                current = self.last_by_source.get(source.key)
                if current is None or current.detected_at < detection.detected_at:
                    self.last_by_source[source.key] = detection
            if self.latest is None or self.latest.detected_at < detection.detected_at:
                self.latest = detection
        ordered = sorted(
            merged.values(), key=lambda d: (d.detected_at, d.id), reverse=True
        )
        self.recent = deque(ordered[:RECENT_MAX], maxlen=RECENT_MAX)
        if anonymous and rows:
            self._maybe_check_session()

    def _remember_id(self, ident: int) -> bool:
        """True when ``ident`` is new."""
        if ident in self._seen_ids:
            self._seen_ids.move_to_end(ident)
            return False
        self._seen_ids[ident] = None
        if len(self._seen_ids) > SEEN_IDS_MAX:
            self._seen_ids.popitem(last=False)
        return True

    @callback
    def _on_detection_event(self, event: DetectionStreamEvent) -> None:
        self.detection_stream.last_event = dt_util.utcnow()
        if isinstance(event, StreamDetection):
            self.async_handle_detection(event.detection)
        elif isinstance(event, StreamPending):
            self.pending = event.items
            async_dispatcher_send(
                self.hass, SIGNAL_PENDING.format(self.config_entry.entry_id)
            )

    @callback
    def async_handle_detection(self, detection: Detection) -> None:
        """One pushed detection (§7.3)."""
        if not self._remember_id(detection.id):
            return
        if detection.confidence < self.min_confidence:
            return
        if self.client.access.mode is AccessMode.PASSWORD and (
            detection.source is None or not detection.source.display_name
        ):
            # With privateMode off an expired session silently degrades to the
            # guest view instead of answering 401 (B1 finding).
            self._maybe_check_session()

        source = self.registry.observe_detection(detection.source)
        source_key = source.key if source else None
        self.latest = detection
        self.recent.appendleft(detection)
        if source_key is not None:
            self.last_by_source[source_key] = detection
        if detection.image is not None:
            self.image_credits[detection.scientific_name] = detection.image
            self.image_credits.move_to_end(detection.scientific_name)
            while len(self.image_credits) > IMAGE_CREDITS_MAX:
                self.image_credits.popitem(last=False)

        is_new = self._is_new_species(detection)
        if is_new:
            self._slow_due = True

        payload = self._event_payload(
            detection, source.name if source else None, source_key, is_new
        )
        self.hass.bus.async_fire(EVENT_DETECTION, payload)
        if is_new:
            self.hass.bus.async_fire(EVENT_NEW_SPECIES, payload)
        async_dispatcher_send(
            self.hass,
            SIGNAL_DETECTION.format(self.config_entry.entry_id),
            detection,
            source_key,
            is_new,
        )
        self.hass.async_create_task(self.async_request_refresh(), eager_start=True)

    def _is_new_species(self, detection: Detection) -> bool:
        """The new-species rule (§7.4)."""
        if detection.is_new_species is not True:
            return False
        if detection.days_since_first_seen not in (None, 0):
            return False
        self._roll_date(self.current_server_date())
        if detection.scientific_name in self._announced:
            return False
        self._announced.add(detection.scientific_name)
        return True

    def _event_payload(
        self,
        detection: Detection,
        source_name: str | None,
        source_key: str | None,
        is_new: bool,
    ) -> dict[str, Any]:
        detected_at = detection.detected_at.isoformat()
        return {
            "entry_id": self.config_entry.entry_id,
            "source": source_name,
            "source_key": source_key,
            "common_name": detection.common_name,
            "scientific_name": detection.scientific_name,
            "species_code": detection.species_code,
            "confidence": detection.confidence,
            "detection_id": detection.id,
            "timestamp": detected_at,
            "detected_at": detected_at,
            "is_new_species": detection.is_new_species,
            "days_since_first_seen": detection.days_since_first_seen or None,
            "days_this_year": detection.days_this_year,
            "days_this_season": detection.days_this_season,
            "current_season": detection.current_season,
        }

    @callback
    def _maybe_check_session(self) -> None:
        if self.client.access.mode is not AccessMode.PASSWORD:
            return
        now = dt_util.utcnow()
        if (
            self._last_session_check is not None
            and now - self._last_session_check < SESSION_CHECK_INTERVAL
        ):
            return
        self._last_session_check = now
        self.config_entry.async_create_background_task(
            self.hass, self._async_check_session(), "birdnet_go session check"
        )

    async def _async_check_session(self) -> None:
        """Call a session-only route: a 401 there makes the client sign in."""
        try:
            listing = await self.client.audio_sources()
        except BirdNetGoAuthError:
            if self._access_mode_changed():
                self._check_access()
            else:
                self.config_entry.async_start_reauth(self.hass)
            return
        except BirdNetGoError as err:
            _LOGGER.debug("Session check failed: %s", err)
            return
        self._check_access()
        self.registry.observe_listing(listing)

    # --- push: streams -----------------------------------------------------------

    @callback
    def async_start_streams(self) -> None:
        """Run the SSE readers as entry background tasks (§2.3 step 7)."""
        entry = self.config_entry
        detections = ReconnectingStream(
            self.client.detection_events,
            self._on_detection_event,
            self._on_detection_state,
            backoff_min=STREAM_BACKOFF_MIN,
            backoff_max=STREAM_BACKOFF_MAX,
            name="detection stream",
        )
        self._stream_tasks = [
            entry.async_create_background_task(
                self.hass, detections.run(), "birdnet_go detection stream"
            )
        ]
        if self.audio_level_interval > 0 and not self.guest:
            self.audio_stream_connected = False
            self.audio_stream.connected = False
            levels = ReconnectingStream(
                self.client.audio_level_frames,
                self._on_level_frame,
                self._on_audio_state,
                backoff_min=STREAM_BACKOFF_MIN,
                backoff_max=STREAM_BACKOFF_MAX,
                name="audio level stream",
            )
            self._stream_tasks.append(
                entry.async_create_background_task(
                    self.hass, levels.run(), "birdnet_go audio level stream"
                )
            )
            if self._unsub_flush is None:
                self._unsub_flush = async_track_time_interval(
                    self.hass,
                    self._flush_entity_window,
                    timedelta(seconds=self.audio_level_interval),
                    name="birdnet_go audio level flush",
                )
        else:
            self.audio_stream_connected = None

    @callback
    def async_restart_streams(self) -> None:
        """Reopen both streams, for example after signing in again."""
        for task in self._stream_tasks:
            task.cancel()
        self._stream_tasks = []
        self.async_start_streams()

    @callback
    def _on_detection_state(self, connected: bool, error: Exception | None) -> None:
        stats = self.detection_stream
        if connected:
            if stats.connects:
                stats.reconnects += 1
                # Fill whatever the outage missed.
                self._backfill_due = True
                self.hass.async_create_task(
                    self.async_request_refresh(), eager_start=True
                )
            stats.connects += 1
        stats.connected = connected
        stats.last_error = type(error).__name__ if error else None
        self.stream_connected = connected
        async_dispatcher_send(
            self.hass, SIGNAL_STREAM_STATE.format(self.config_entry.entry_id)
        )
        if isinstance(error, BirdNetGoAuthError):
            self.config_entry.async_start_reauth(self.hass)

    @callback
    def _on_audio_state(self, connected: bool, error: Exception | None) -> None:
        stats = self.audio_stream
        if connected:
            if stats.connects:
                stats.reconnects += 1
            stats.connects += 1
        stats.connected = connected
        stats.last_error = type(error).__name__ if error else None
        if self.audio_stream_connected != connected:
            self.audio_stream_connected = connected
            async_dispatcher_send(
                self.hass,
                SIGNAL_AUDIO_LEVEL.format(self.config_entry.entry_id),
                frozenset(self.audio_levels),
            )

    # --- push: audio levels ------------------------------------------------------

    @callback
    def _on_level_frame(self, frame: AudioLevelFrame) -> None:
        """About 16 frames a second: keep this cheap (§7.3)."""
        self.audio_stream.last_event = dt_util.utcnow()
        if not frame:
            return
        self.registry.observe_levels(frame)
        live = bool(self._live_callbacks)
        for sample in frame:
            source = self.registry.resolve_registry_id(sample.registry_id, sample.name)
            if source is None:
                continue
            window = self._entity_windows.get(source.key)
            if window is None:
                window = self._entity_windows[source.key] = _Window()
            window.add(sample.level, sample.clipping)
            if live:
                lwindow = self._live_windows.get(source.key)
                if lwindow is None:
                    lwindow = self._live_windows[source.key] = _Window()
                lwindow.add(sample.level, sample.clipping)

    @callback
    def _flush_entity_window(self, _now: datetime | None = None) -> None:
        changed: set[str] = set()
        for key, window in self._entity_windows.items():
            level = AudioLevel(window.level, window.clipping)
            if self.audio_levels.get(key) != level:
                self.audio_levels[key] = level
                changed.add(key)
        self._entity_windows = {}
        if changed:
            async_dispatcher_send(
                self.hass,
                SIGNAL_AUDIO_LEVEL.format(self.config_entry.entry_id),
                frozenset(changed),
            )

    @callback
    def async_subscribe_live_levels(
        self, live_callback: LiveLevelsCallback
    ) -> CALLBACK_TYPE:
        """Live audio levels every ``LIVE_LEVELS_INTERVAL`` seconds."""
        self._live_callbacks.append(live_callback)
        if self._unsub_live is None:
            self._unsub_live = async_track_time_interval(
                self.hass,
                self._flush_live_window,
                timedelta(seconds=LIVE_LEVELS_INTERVAL),
                name="birdnet_go live levels",
            )

        @callback
        def unsubscribe() -> None:
            if live_callback in self._live_callbacks:
                self._live_callbacks.remove(live_callback)
            if not self._live_callbacks and self._unsub_live is not None:
                self._unsub_live()
                self._unsub_live = None
                self._live_windows = {}

        return unsubscribe

    @callback
    def _flush_live_window(self, _now: datetime | None = None) -> None:
        levels = {
            key: AudioLevel(window.level, window.clipping)
            for key, window in self._live_windows.items()
        }
        self._live_windows = {}
        for live_callback in list(self._live_callbacks):
            live_callback(levels)

    @callback
    def _async_stop_timers(self) -> None:
        for unsub in (self._unsub_flush, self._unsub_live):
            if unsub is not None:
                unsub()
        self._unsub_flush = self._unsub_live = None
        self._live_callbacks.clear()
