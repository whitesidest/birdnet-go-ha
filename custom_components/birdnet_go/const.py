"""Constants for the BirdNET-Go integration (architecture.md Appendix A)."""

from __future__ import annotations

from datetime import timedelta

DOMAIN = "birdnet_go"
MANUFACTURER = "BirdNET-Go"

# Config entry
CONF_URL = "url"  # homeassistant.const.CONF_URL
CONF_VERIFY_SSL = "verify_ssl"  # homeassistant.const
CONF_PASSWORD = "password"  # homeassistant.const
CONF_EXCLUDED_SOURCES = "excluded_sources"
CONF_MIN_CONFIDENCE = "min_confidence"
CONF_AUDIO_LEVEL_INTERVAL = "audio_level_interval"
CONF_REGISTER_CARDS = "register_cards"

DEFAULT_PORT = 8080
DEFAULT_VERIFY_SSL = True
DEFAULT_MIN_CONFIDENCE = 0.0
DEFAULT_AUDIO_LEVEL_INTERVAL = 10
MIN_AUDIO_LEVEL_INTERVAL = 0
MAX_AUDIO_LEVEL_INTERVAL = 300
DEFAULT_REGISTER_CARDS = True

# Server
LOGIN_USERNAME = "birdnet-client"
MIN_SUPPORTED_BUILD = "20260716"

# Polling and streams
SCAN_INTERVAL = timedelta(minutes=5)
REFRESH_COOLDOWN = 15  # seconds
HEALTH_MIN_INTERVAL = timedelta(seconds=60)
SLOW_TIER_INTERVAL = timedelta(minutes=30)
BACKFILL_LIMIT = 50
RECENT_MAX = 50
SNAPSHOT_RECENT = 20
SOURCE_ACTIVE_WINDOW = timedelta(minutes=30)
STALE_SOURCE_DAYS = 7
STREAM_BACKOFF_MIN = 5
STREAM_BACKOFF_MAX = 300
STREAM_READ_TIMEOUT = 90
LIVE_LEVELS_INTERVAL = 0.5
LOGIN_MIN_INTERVAL = 30

# Media proxy
MEDIA_SIGN_HOURS = 24
MEDIA_SIGN_REUSE_HOURS = 12
MEDIA_CACHE_BYTES = 32 * 1024 * 1024
MEDIA_CACHE_ITEM_BYTES = 4 * 1024 * 1024
MEDIA_CONCURRENCY = 4
MEDIA_TIMEOUT = 30

# Frontend
FRONTEND_URL_BASE = "/birdnet_go/static"
FRONTEND_BUNDLE = "birdnet-go-cards.js"

# Dispatcher signals (format with entry_id)
SIGNAL_DETECTION = "birdnet_go_detection_{}"
SIGNAL_STREAM_STATE = "birdnet_go_stream_state_{}"
SIGNAL_AUDIO_LEVEL = "birdnet_go_audio_level_{}"
SIGNAL_PENDING = "birdnet_go_pending_{}"
SIGNAL_SOURCES = "birdnet_go_sources_{}"

# Bus events
EVENT_DETECTION = "birdnet_go_detection"
EVENT_NEW_SPECIES = "birdnet_go_new_species"

# Event entity types
EVENT_TYPE_DETECTION = "detection"
EVENT_TYPE_NEW_SPECIES = "new_species"
EVENT_TYPE_NEW_THIS_YEAR = "new_this_year"
EVENT_TYPE_NEW_THIS_SEASON = "new_this_season"
EVENT_TYPES = [
    EVENT_TYPE_DETECTION,
    EVENT_TYPE_NEW_SPECIES,
    EVENT_TYPE_NEW_THIS_YEAR,
    EVENT_TYPE_NEW_THIS_SEASON,
]
# Recent rows searched for a pushed detection's year and season flags.
TRACKING_LOOKUP_LIMIT = 20

# Legacy, remove with B3: the v1 config entry keys and defaults still used by
# the v0.2.0 config flow and by setup's v1 fallback (architecture.md §19.3).
CONF_HOST = "host"
CONF_PORT = "port"
CONF_SSL = "ssl"
CONF_TOKEN = "token"
DEFAULT_SSL = False
