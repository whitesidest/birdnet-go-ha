# BirdNET-Go for Home Assistant: architecture and contracts

The design of the v1.0 integration and its Lovelace cards. Backend and
frontend work proceeds in parallel against this document, so it states
decisions, not options.

Which document wins:

- Facts about the BirdNET-Go server: [`api-contract.md`](api-contract.md).
- The design of the integration and the cards: this document.
- TypeScript field names: [`frontend/src/types/contract.ts`](../frontend/src/types/contract.ts),
  which mirrors [section 10](#10-websocket-api), [section 11](#11-media-proxy)
  and [section 16](#16-card-configuration-and-dashboard-strategy). A change to
  one is made to the other in the same pull request.

Later issues cite sections as `architecture.md §N`. Section numbers are
stable; add new material as subsections.

Contents:

- [1 Principles](#1-principles)
- [2 Modules](#2-module-layout)
- [3 Access and authentication](#3-access-modes-and-authentication)
- [4 Data model](#4-data-model)
- [5 API client](#5-api-client)
- [6 Source identity](#6-source-identity)
- [7 Runtime and coordinator](#7-runtime-and-coordinator)
- [8 Config entry and flows](#8-config-entry-flows-and-options)
- [9 Entities and events](#9-entities-and-events)
- [10 WebSocket API](#10-websocket-api)
- [11 Media proxy](#11-media-proxy)
- [12 Services](#12-services)
- [13 Repairs](#13-repairs)
- [14 Diagnostics](#14-diagnostics)
- [15 Frontend](#15-frontend-architecture)
- [16 Card configuration](#16-card-configuration-and-dashboard-strategy)
- [17 Design system](#17-design-system)
- [18 Visual specification](#18-visual-specification-per-card)
- [19 File ownership](#19-file-ownership-per-issue)
- [20 Decisions and open items](#20-decisions-on-open-questions-and-what-stays-open)
- [Appendix A Constants](#appendix-a-constants)
- [Appendix B Translation keys](#appendix-b-translation-keys)

## 1. Principles

1. **Layering.** `api/` talks HTTP and returns typed values. The coordinator
   and `SourceRegistry` turn those into integration state. Entities, the
   WebSocket API, services and diagnostics only read that state. Nothing above
   `api/` builds a BirdNET-Go URL or reads a raw payload.
2. **Push first.** Detections arrive on the SSE stream and reach entities and
   cards immediately. Polling only refreshes aggregates and server health.
3. **Cards read the WebSocket API, not entity attributes.** Entities stay
   small and recorder-friendly. Cards get complete, typed data.
4. **Media goes through Home Assistant.** Browsers never contact BirdNET-Go.
   That makes remote access work and keeps the server's session cookie inside
   Home Assistant.
5. **Read-only in v1.0.** The integration sends `GET` requests plus the login
   and logout `POST`s. Review, lock and delete actions are not in v1.0.
6. **Existing installs keep their entities.** Unique ids and device
   identifiers from v0.2.0 are preserved ([§9.1](#91-unique-ids-and-devices)).
7. **Private by default.** Stream URLs, coordinates, passwords and cookies
   never reach entity state, logs, diagnostics or the WebSocket API.
8. **Minimum Home Assistant is 2025.2.** Everything named here exists in that
   release.

## 2. Module layout

```text
custom_components/birdnet_go/
├── __init__.py          setup, unload, migration hook, device removal hook
├── manifest.json
├── const.py             constants (Appendix A)
├── api/                 no Home Assistant imports
│   ├── __init__.py      re-exports the public names
│   ├── client.py        BirdNetGoClient: requests, login, re-login
│   ├── models.py        frozen dataclasses and their parsers
│   ├── sse.py           SSE parser and reconnecting streams
│   └── errors.py        exception taxonomy
├── runtime.py           BirdNetGoRuntime, BirdNetGoConfigEntry
├── coordinator.py       BirdNetGoCoordinator, CoordinatorData
├── sources.py           SourceRegistry, Source
├── migration.py         config entry v1 → v2
├── config_flow.py       user, credentials, reauth, reconfigure, options
├── entity.py            BirdNetGoHubEntity, BirdNetGoSourceEntity
├── sensor.py
├── binary_sensor.py
├── event.py
├── image.py
├── websocket_api.py     commands and the subscription
├── http.py              media proxy view and cache
├── services.py          response services
├── services.yaml
├── diagnostics.py
├── repairs.py           issue creation and clearing
├── frontend.py          serves and registers the card bundle
├── icons.json
├── strings.json
├── translations/en.json
├── quality_scale.yaml
└── www/                 built card bundle (not committed)
frontend/                TypeScript sources of the cards (§15)
tests/                   pytest; tests/mock_server/ is the mock BirdNET-Go
```

### 2.1 Responsibilities and import rules

| Module | Owns | May import |
|---|---|---|
| `api/*` | HTTP, auth, SSE framing, parsing, errors | standard library, `aiohttp`, `yarl` only |
| `const.py` | constants | nothing from the integration |
| `sources.py` | source identity and its storage | `api`, `const`, HA helpers |
| `coordinator.py` | polling, push state, new-species rule, signals | `api`, `sources`, `const` |
| `runtime.py` | the per-entry container | `api`, `coordinator`, `sources` |
| `entity.py`, platforms | entities | `runtime`, `coordinator`, `const` |
| `websocket_api.py`, `http.py`, `services.py`, `diagnostics.py`, `repairs.py` | their surface | `runtime`, `coordinator`, `sources`, `api.models`, `api.errors`, `const` |
| `frontend.py` | bundle registration | `const` |

`api/` must import neither `homeassistant` nor anything from the rest of the
integration. A test asserts this by importing `api` in a subprocess with
`homeassistant` blocked. mypy runs `api/*` in strict mode.

No module outside `api/` constructs a `/api/v2/...` path. No module outside
`http.py` constructs a `/api/birdnet_go/...` media path except through
`http.media_paths()` ([§11.1](#111-routes)).

### 2.2 `manifest.json`

```json
{
  "domain": "birdnet_go",
  "name": "BirdNET-Go",
  "codeowners": ["@whitesidest"],
  "config_flow": true,
  "dependencies": ["http", "websocket_api"],
  "after_dependencies": ["frontend"],
  "documentation": "https://github.com/whitesidest/birdnet-go-ha",
  "integration_type": "hub",
  "iot_class": "local_push",
  "issue_tracker": "https://github.com/whitesidest/birdnet-go-ha/issues",
  "requirements": [],
  "version": "1.0.0"
}
```

There are no runtime requirements: the client uses the `aiohttp` that Home
Assistant ships.

`quality_scale` is left out of the manifest; the self-assessment lives in
`quality_scale.yaml` (B7). `version` is set by the release issue (D3).

### 2.3 Setup and unload

`async_setup(hass, config)` runs once and registers everything that is not
tied to one entry:

```python
async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    websocket_api.async_setup(hass)  # §10
    http.async_setup(hass)  # §11
    services.async_setup(hass)  # §12
    return True
```

`CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)`.

`async_setup_entry(hass, entry)` in order:

1. Create a dedicated session:
   `async_create_clientsession(hass, verify_ssl=..., cookie_jar=aiohttp.CookieJar(unsafe=True))`.
   The shared Home Assistant session is not used, because its cookie jar is
   shared with other integrations.
2. `client = BirdNetGoClient(session, url, password=..., verify_ssl=...)`, then
   `await client.async_connect()` ([§3.2](#32-detection-and-login)).
3. `registry = SourceRegistry(hass, entry)`, `await registry.async_load()`.
4. `coordinator = BirdNetGoCoordinator(hass, entry, client, registry)`, then
   `await coordinator.async_config_entry_first_refresh()`.
5. `entry.runtime_data = BirdNetGoRuntime(client, coordinator, registry)`.
6. `await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)`
   with `PLATFORMS = [BINARY_SENSOR, EVENT, IMAGE, SENSOR]`.
7. `coordinator.async_start_streams()`: the SSE readers run as
   `entry.async_create_background_task(...)`, so unload cancels them.
8. `await frontend.async_register(hass, entry)` ([§15.4](#154-serving-and-registering-the-bundle)).
9. `repairs.async_update_issues(hass, entry)` ([§13](#13-repairs)).
10. `entry.async_on_unload(entry.add_update_listener(_async_reload_entry))`.

Errors in steps 2 and 4 map as follows:

| Raised by the client | Setup raises |
|---|---|
| `BirdNetGoAuthError` (including `BirdNetGoAuthUnsupportedError`) | `ConfigEntryAuthFailed` |
| `BirdNetGoConnectionError`, `BirdNetGoTimeoutError`, `BirdNetGoRateLimitError`, `BirdNetGoResponseError` | `ConfigEntryNotReady` |

`async_unload_entry` unloads the platforms, calls
`frontend.async_unregister(hass, entry)`, then `await client.async_close()`
(a best-effort logout). Background tasks and the session are cleaned up by
Home Assistant. No task may outlive the entry: the harness's
lingering-task check is part of the setup, unload and reload tests.

`async_remove_entry` deletes the source store ([§6.4](#64-storage)) and the
entry's repair issues.

`async_remove_config_entry_device(hass, entry, device)` returns `True` for a
source device whose source is not currently present ([§6.5](#65-stale-sources)),
and `False` for the hub device and for present sources.

`async_migrate_entry` is imported from `migration.py`
([§8.2](#82-migration-from-version-1)).

### 2.4 Stub signatures

B2 lays down `__init__.py` with all of the wiring above. So that the wiring
imports cleanly before the owning issue lands, B2 also creates these modules
as stubs with exactly these signatures. The owning issue
([§19](#19-file-ownership-per-issue)) replaces the body and keeps the signature.

```python
# websocket_api.py
@callback
def async_setup(hass: HomeAssistant) -> None: ...


# http.py
@callback
def async_setup(hass: HomeAssistant) -> None: ...
def media_paths(entry_id: str, detection: Detection) -> DetectionMediaPaths: ...
def species_image_path(entry_id: str, scientific_name: str) -> str: ...


# services.py
@callback
def async_setup(hass: HomeAssistant) -> None: ...


# repairs.py
@callback
def async_update_issues(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None: ...
@callback
def async_delete_issues(hass: HomeAssistant, entry_id: str) -> None: ...


# frontend.py
async def async_register(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None: ...
@callback
def async_unregister(hass: HomeAssistant, entry: BirdNetGoConfigEntry) -> None: ...


# event.py, image.py
async def async_setup_entry(
    hass: HomeAssistant,
    entry: BirdNetGoConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None: ...
```

## 3. Access modes and authentication

### 3.1 Modes

The integration records how it reaches the server as an `AccessMode`. The
names match the mock server's modes (`tests/mock_server`).

| `AccessMode` | Meaning | Server answer that leads to it |
|---|---|---|
| `open` | No credentials needed | `security.accessAllowed: true` on a request without a session. Covers security switched off and the subnet bypass. |
| `password` | Signed in with the stored password | `accessAllowed: false`, a password is stored, login succeeds |
| `guest` | Anonymous, limited reads | `accessAllowed: false`, `privateMode: false`, no password stored |

There is no `private` or `bypass` access mode. `privateMode` is a property of
the server (`AccessState.private_mode`): it decides whether `guest` is
possible. The bypass is `open` with `AccessState.via_bypass = True`, kept for
diagnostics because such an entry loses access if Home Assistant moves to
another subnet.

Mapping to the mock's modes:

| Mock mode | Integration without a password | Integration with a password |
|---|---|---|
| `open` | `open` | `open` (the password is unused) |
| `password`, `guest` (the same server setup) | `guest` | `password` |
| `private` | setup fails with `ConfigEntryAuthFailed`; the config flow requires a password | `password` |

`open` and `password` are the **privileged** modes: every endpoint in the
contract is available and sources have names.

### 3.2 Detection and login

`BirdNetGoClient.async_connect()`:

1. Clear the cookie jar. A live session makes `accessAllowed` read `true`, so
   the probe must be anonymous.
2. `GET /api/v2/app/config`. Never call `auth/status`: it cannot tell the
   bypass from a session.
3. Decide:

   | `accessAllowed` | password stored | `basicEnabled` | `privateMode` | Result |
   |---|---|---|---|---|
   | `true` | any | any | any | `open` |
   | `false` | yes | `true` | any | log in → `password` |
   | `false` | yes | `false` | any | `BirdNetGoAuthUnsupportedError` |
   | `false` | no | any | `true` | `BirdNetGoAuthError` |
   | `false` | no | any | `false` | `guest`, confirmed by step 4 |

   A missing `privateMode` key (older builds) counts as `false`.
4. For `guest`, `GET /api/v2/health` must succeed. A `401` means the server is
   private after all: raise `BirdNetGoAuthError`.

Login ([api-contract.md, Login](api-contract.md#login-basic-auth-the-only-non-oauth-method)):

1. `POST /api/v2/auth/login` with
   `{"username": "birdnet-client", "password": <stored>, "rememberBrowser": true}`.
   The username is the constant `LOGIN_USERNAME`; the upstream web UI
   hardcodes the same value, so there is no username field anywhere.
   `rememberBrowser` is always `true`.
2. `GET <redirectUrl>` with `allow_redirects=False`. `redirectUrl` already
   contains the base path: join it to the server's origin, not to the base
   URL. Expect `302` and a session cookie. The cookie's name differs between
   builds (`_gothic_session`, `birdnet_session`); never look for a name, just
   keep the jar.
3. A `200` login response without `redirectUrl` ("authentication is not
   required") is success with nothing to exchange.

Login outcomes: `401` → `BirdNetGoAuthError`; `429` → `BirdNetGoRateLimitError`
with `retry_after`; anything else non-2xx → `BirdNetGoResponseError`.

### 3.3 Staying signed in

- A `401` on any request or stream in `open` or `password` mode means the
  session ended or the server's security changed. The client runs
  `async_connect()` again **once** and retries the request once.
- Concurrent `401`s share one reconnect (an `asyncio.Lock`). The client makes
  at most one login attempt per `LOGIN_MIN_INTERVAL` (30 s); requests inside
  that window fail with the previous error instead of logging in again.
- If the server rejects the password on login, the client remembers that and
  re-raises the same `BirdNetGoAuthError` on every later `401` without
  posting the password again; only a new client (after reauth or a reload)
  logs in again. A `429` on login holds off the next attempt for
  `max(LOGIN_RATE_LIMIT_MIN, Retry-After)` (at least 30 s).
- Logout is a single `POST` that does not follow redirects.
- If the reconnect raises `BirdNetGoAuthError`, the coordinator raises
  `ConfigEntryAuthFailed`, which starts the reauth flow.
- If the reconnect ends in a different mode than before (for example the
  server enabled security and the entry has no password, so `open` became
  `guest`), the coordinator schedules a reload of the entry so that entities
  and repairs match the new mode.
- In `guest` mode the slow poll tier ([§7.2](#72-polling)) repeats the
  anonymous probe; if `accessAllowed` has become `true`, the coordinator
  schedules a reload.
- A `401` in `guest` mode means the server turned private. The reconnect
  raises `BirdNetGoAuthError` and the reauth flow asks for the password.

### 3.4 Request rules

- Never send an `Authorization` header. A stale bearer token is rejected
  before the session or bypass is considered.
- Never send `X-Ingress-Path` or `X-Forwarded-Prefix`.
- CSRF applies only to unsafe methods other than login and logout. The client
  sends none, so it has no CSRF handling. A future write action must fetch
  `app/config` and send `X-CSRF-Token` ([§20.2](#202-deferred-to-after-v10)).
- All paths are joined to the configured base URL, which may contain a path
  (`https://birdnet.example/birdnet`).
- `Accept: application/json` on REST calls, `Accept: text/event-stream` on
  streams. Default timeout 20 s total for REST, 30 s for media.
- `async_close()` sends `POST /api/v2/auth/logout` when the client holds a
  session it created, with a 5 s timeout, ignoring every error.

## 4. Data model

`api/models.py`. Every class is `@dataclass(frozen=True, slots=True)` with a
`from_dict` (or `from_list`) classmethod. Timestamps are timezone-aware
`datetime`s. Sequences are tuples.

**Tolerant parsing.** Unknown keys are ignored. A missing or wrongly typed
optional field becomes `None` (or its default). A list item that lacks a
required field is skipped and logged at debug level; the rest of the list
still parses. `BirdNetGoParseError` is raised only when the top level is not
the expected object or array. Numbers given as strings are coerced.
Timestamps with nanosecond fractions parse. Nothing in the model stores
`latitude`, `longitude`, weather or `clipName`.

### 4.1 Access

```python
class AccessMode(StrEnum):
    OPEN = "open"
    PASSWORD = "password"
    GUEST = "guest"


class AppConfig:
    version: str | None
    base_path: str  # "" when absent
    security_enabled: bool  # security.enabled
    access_allowed: bool  # security.accessAllowed
    private_mode: bool  # security.privateMode, default False
    basic_auth_enabled: bool  # security.authConfig.basicEnabled
    oauth_providers: tuple[str, ...]  # security.authConfig.enabledProviders


class AccessState:
    mode: AccessMode
    security_enabled: bool
    private_mode: bool
    via_bypass: bool  # mode is OPEN and security_enabled
    version: str | None
```

`csrfToken`, `sentry` and UI preferences are not parsed.

### 4.2 Health

```python
class Health:
    status: str  # "healthy" when well
    version: str | None
    build_date: datetime | None
    database_status: str | None
    timestamp: datetime | None  # server-local, with offset
    uptime_seconds: float | None  # falls back to parsing the Go duration in `uptime`
    cpu_percent: float | None  # system.cpu_usage
    memory_used_percent: float | None
    memory_used_mb: float | None
    memory_total_mb: float | None
    disk_used_percent: float | None
    disk_free_gb: float | None
    disk_total_gb: float | None

    @property
    def started_at(self) -> datetime | None: ...  # timestamp - uptime_seconds
    @property
    def utc_offset(self) -> timedelta | None: ...  # timestamp.utcoffset()
```

`system/info` is not used: it needs a session and exposes the hostname.

### 4.3 Detections

```python
class SourceInfo:  # the aliases one payload carried
    registry_id: str | None  # "rtsp_e0f5dcab"
    url: str | None  # REST source.id; sensitive, repr=False
    display_name: str | None
    type: str | None


class BirdImage:  # SSE only
    author_name: str | None
    license_name: str | None
    license_url: str | None
    source_provider: str | None


class Detection:
    id: int  # required
    detected_at: datetime  # required, see below
    begin_time: datetime | None
    end_time: datetime | None
    scientific_name: str  # required
    common_name: str  # required
    species_code: str | None
    confidence: float  # 0..1, clamped
    has_clip: bool  # clipName is a non-empty string
    source: SourceInfo | None  # None when the payload had no source
    verified: str | None  # "unverified" | "correct" | "false_positive"
    locked: bool
    is_new_species: bool  # isNewSpecies is True; absent → False
    days_since_first_seen: int | None  # absent → None ("unknown or 0")
    is_new_this_year: bool | None  # REST only
    is_new_this_season: bool | None  # REST only
    days_this_year: int | None  # REST only
    days_this_season: int | None  # REST only
    current_season: str | None  # REST only
    image: BirdImage | None  # SSE only
```

`source.id` is classified by content: a value containing `://` is a URL,
anything else is a registry id. This holds for REST (`rtsp://...`) and SSE
(`rtsp_<hash>`).

**`detected_at`.** REST `timestamp` equals `date` + `time`. SSE `timestamp` is
the moment the event was sent, about 20 seconds later. To give one detection
the same time on both paths, `detected_at` is `date` + `time` in the UTC
offset taken from `timestamp` (or `beginTime` if that is missing); it falls
back to `timestamp` only when `date` or `time` is absent. Detections are
identified by `id`; the same `id` from REST and SSE is the same detection.

```python
class PendingDetection:  # SSE `pending` items
    common_name: str  # `species`
    scientific_name: str
    status: str  # "active" | "approved" | ...
    first_detected: datetime  # from unix seconds
    last_updated: datetime
    source_name: str | None  # `source`; "" → None
    source_id: str | None  # `sourceID`, a registry id
    hit_count: int


class DetectionQuery:  # arguments of client.detections()
    limit: int = 20  # numResults
    offset: int = 0
    species: str | None = None  # scientific name
    source: str | None = None  # display name
    start_date: date | None = None
    end_date: date | None = None
    min_confidence: float | None = None  # 0..1, sent as confidence=>=NN


class DetectionPage:
    items: tuple[Detection, ...]
    total: int
    limit: int
    offset: int
```

### 4.4 Analytics

```python
class DailySpecies:  # analytics/species/daily
    scientific_name: str
    common_name: str
    species_code: str | None
    count: int
    hourly_counts: tuple[int, ...]  # always 24; padded or cut
    max_confidence: float | None
    first_heard: time | None  # "HH:MM:SS"
    latest_heard: time | None
    in_new_window: bool  # is_new_species (window flag, not "today")
    days_since_first_seen: int | None

    @property
    def first_seen_today(self) -> bool:
        return self.in_new_window and not self.days_since_first_seen


class SpeciesSummary:  # analytics/species/summary
    scientific_name: str
    common_name: str
    species_code: str | None
    count: int
    first_heard: datetime | None  # first within the requested range
    last_heard: datetime | None
    avg_confidence: float | None
    max_confidence: float | None


class SourceCount:  # analytics/sources
    analytics_id: str
    name: str
    count: int


class DailyCount:  # analytics/time/daily
    date: date
    count: int


class SunTimes:  # analytics/sun, None when available is false
    date: date
    civil_dawn: int  # minutes after local midnight
    sunrise: int
    sunset: int
    civil_dusk: int
```

`thumbnail_url` fields are ignored: the integration builds its own media
paths ([§11](#11-media-proxy)).

### 4.5 Sources and audio levels

```python
class AudioSource:  # system/audio/sources, streams/sources
    registry_id: str
    name: str
    type: str  # "rtsp" | "http" | "hls" | "rtmp" | "udp" | "audio_card" | ...


class AudioLevelSample:  # one entry of an audio-level frame
    registry_id: str
    name: str | None
    level: int  # 0..100, clamped
    clipping: bool
```

`state` from the source listings is not parsed: it is unreliable.

### 4.6 Stream events

```python
class StreamConnected: ...  # `connected`


class StreamHeartbeat: ...  # `heartbeat` and comment lines


class StreamDetection:  # `detection`
    detection: Detection


class StreamPending:  # `pending`
    items: tuple[PendingDetection, ...]


type DetectionStreamEvent = (
    StreamConnected | StreamHeartbeat | StreamDetection | StreamPending
)
type AudioLevelFrame = tuple[AudioLevelSample, ...]
```

A `detection` is recognised by the SSE event name `detection`, by an in-band
`eventType` of `detection` or `new_detection`, or by having both `id` and
`commonName`. Unknown event names are ignored.

## 5. API client

### 5.1 `BirdNetGoClient`

```python
class BirdNetGoClient:
    def __init__(
        self,
        session: aiohttp.ClientSession,
        base_url: str,
        *,
        password: str | None = None,
        verify_ssl: bool = True,
    ) -> None: ...

    @property
    def base_url(self) -> str: ...
    @property
    def access(self) -> AccessState: ...  # raises before async_connect()

    async def async_connect(self) -> AccessState: ...
    async def async_close(self) -> None: ...
    # Anonymous app/config, used by the config flow.
    async def async_probe(self) -> AppConfig: ...

    async def health(self) -> Health: ...
    async def audio_sources(self) -> tuple[AudioSource, ...]: ...
    async def recent_detections(self, limit: int = 50) -> tuple[Detection, ...]: ...
    async def detections(self, query: DetectionQuery) -> DetectionPage: ...
    async def species_daily(
        self, day: date | None = None
    ) -> tuple[DailySpecies, ...]: ...
    async def species_summary(
        self, start: date | None = None, end: date | None = None
    ) -> tuple[SpeciesSummary, ...]: ...
    async def source_counts(
        self, start: date, end: date
    ) -> tuple[SourceCount, ...]: ...
    async def daily_counts(
        self, start: date, end: date, species: str | None = None
    ) -> tuple[DailyCount, ...]: ...
    async def sun(self, day: date | None = None) -> SunTimes | None: ...

    def media(
        self, kind: MediaKind, ident: str | int, *, range_header: str | None = None
    ) -> AbstractAsyncContextManager[MediaResponse]: ...

    def detection_events(self) -> AsyncIterator[DetectionStreamEvent]: ...
    def audio_level_frames(self) -> AsyncIterator[AudioLevelFrame]: ...
```

Endpoint mapping:

| Method | Request |
|---|---|
| `health` | `GET /health` |
| `audio_sources` | `GET /system/audio/sources`; on `404` falls back to `GET /streams/sources`. Call only in privileged modes. |
| `recent_detections` | `GET /detections/recent?limit=` |
| `detections` | `GET /detections` with `numResults`, `offset`, and when set: `queryType=species&species=`, `source=`, `start_date=`, `end_date=`, `confidence=>=NN` (percent, integer). Never `includeWeather`. |
| `species_daily` | `GET /analytics/species/daily?date=` |
| `species_summary` | `GET /analytics/species/summary` with both dates or neither |
| `source_counts` | `GET /analytics/sources?start_date=&end_date=` |
| `daily_counts` | `GET /analytics/time/daily?start_date=&end_date=[&species=]` |
| `sun` | `GET /analytics/sun?date=` |
| `media(SPECIES_IMAGE, name)` | `GET /media/image/{quoted name}` |
| `media(SPECTROGRAM, id)` | `GET /spectrogram/{id}` |
| `media(AUDIO, id)` | `GET /media/audio?id={id}`, forwarding `Range` |
| `detection_events` | `GET /detections/stream` |
| `audio_level_frames` | `GET /streams/audio-level` |

`MediaKind` is a `StrEnum` with `SPECIES_IMAGE = "species"`,
`SPECTROGRAM = "spectrogram"`, `AUDIO = "audio"`. `MediaResponse` exposes
`status`, `content_type`, `content_length`, `headers` (only `Content-Range`,
`Accept-Ranges`, `Retry-After`) and `iter_chunks()`.

`detections()` filters the returned rows again by `min_confidence` on the
client, in case an older server ignores the `confidence` parameter.

### 5.2 Streams (`api/sse.py`)

- `parse_sse(response)` is an async iterator over
  `ServerSentEvent(event: str | None, data: str)`, handling multi-line `data`,
  comment lines and `\r\n`.
- `detection_events()` and `audio_level_frames()` each open **one**
  connection, yield typed values and end by raising when the connection
  drops. A read gap longer than `STREAM_READ_TIMEOUT` (90 s) counts as a drop;
  heartbeats arrive far more often.
- `ReconnectingStream(connect, on_item, on_state)` runs a stream forever:
  on each drop it calls `on_state(False)`, waits with exponential backoff
  from `STREAM_BACKOFF_MIN` (5 s) to `STREAM_BACKOFF_MAX` (300 s) plus up to
  20% jitter, and reconnects. The backoff resets after a connection has
  lasted 60 s. A `401` triggers the client's reconnect logic
  ([§3.3](#33-staying-signed-in)) before the next attempt;
  `BirdNetGoAuthError` ends the loop and is reported through `on_state`.
  `run()` is cancellable and leaves no task behind.

### 5.3 Errors (`api/errors.py`)

```text
BirdNetGoError
├── BirdNetGoConnectionError          DNS, refused, reset, TLS
│   └── BirdNetGoTimeoutError
├── BirdNetGoAuthError                login rejected, or 401 with no way to sign in
│   └── BirdNetGoAuthUnsupportedError the server offers OAuth only
├── BirdNetGoRateLimitError           429; .retry_after: float | None
├── BirdNetGoResponseError            any other 4xx/5xx; .status: int
│   ├── BirdNetGoRangeError           416; .content_range: str | None
│   ├── BirdNetGoNotFoundError        404
│   └── BirdNetGoNotReadyError        503; .retry_after: float | None
└── BirdNetGoParseError               top-level body has the wrong shape
```

Error messages name the endpoint path and status. They never contain the
base URL's host, query strings, the password or cookie values.

## 6. Source identity

One audio source has several identifiers upstream
([api-contract.md, Source identifiers](api-contract.md#source-identifiers-one-source-many-aliases)):

| Alias | Seen in | Example |
|---|---|---|
| registry id | SSE detections and `pending`, source listings, audio levels | `rtsp_e0f5dcab` |
| URL | REST detections (`source.id`) | `rtsp://192.0.2.10:8554/deck` |
| display name | everything, when privileged | `Deck` |
| analytics id | `analytics/sources` | `1`, `5` (several per name) |

`SourceRegistry` (`sources.py`) maps all of them to one **source key**.

### 6.1 The key

The source key is the slug of the display name the source had when it was
first seen:

```python
def slugify_source(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_") or "unknown"
```

This is the v0.2.0 function, unchanged, which is what keeps existing unique
ids. A key never changes once assigned. If a new source's slug is already
taken by a *different, currently present* source, the new one gets
`<slug>_2`, `<slug>_3`, and so on.

```python
class Source:  # mutable, owned by the registry
    key: str
    name: str  # current display name
    type: str  # AudioSource.type, "unknown" until learned
    registry_ids: set[str]
    present: bool  # in the latest successful listing or level frame
    last_seen: date | None  # last day it was present
```

### 6.2 Resolution

`registry.resolve(info: SourceInfo) -> Source | None` returns the source for
whatever aliases a payload carried, in this order:

1. `registry_id` is a known alias → that source.
2. `url` is a known alias → that source.
3. `display_name` is set and `slugify_source(display_name)` matches a source's
   key or the slug of a source's current name → that source.
4. Otherwise `None`.

Whenever one payload carries two aliases of the same source (registry id and
name in a listing, URL and name in a REST detection), the registry binds
both. URL aliases live in memory only.

`registry.observe(...)` adds what is new. A source is **created** only from
an authoritative observation that includes a display name:

- a row of the source listing (`AudioSource`);
- an entry of an audio-level frame;
- a detection whose `source` has a `display_name`.

`analytics/sources` never creates a source: it lists every source the
database has ever had. Its rows are matched by name (rule 3) and counts are
**summed per source key**, because one source can own several analytics ids.

Observation rules:

- Known registry id, new display name → the source was renamed upstream.
  Update `Source.name` and the device name (unless the user renamed the
  device). The key stays.
- Unknown registry id, name slug matches a source whose registry ids are
  all absent from the current listing → the source was re-addressed (its URL,
  and so its hash, changed). Add the registry id to that source.
- Unknown registry id, name slug matches a source that is present under
  another registry id → a second source with the same name. Create
  `<slug>_2`.

`registry.excluded` holds the keys in the `excluded_sources` option
([§8.5](#85-options)). `resolve()` still resolves them, so hub-level data and
events can name them, but they have no device and no entities.

### 6.3 Guest mode

In `guest` mode the registry is inert: `observe()` does nothing and
`resolve()` always returns `None`. Guests get no source names from REST and
only anonymous labels elsewhere, so nothing a guest sees can be tied to a
stable key. Sources stored from an earlier privileged session stay in the
store; their entities are unavailable until access returns.

### 6.4 Storage

`homeassistant.helpers.storage.Store`, version 1, key
`birdnet_go.<entry_id>`, saved with a 10 s delay after changes:

```json
{
  "sources": {
    "front_yard": {
      "name": "Front Yard",
      "type": "rtsp",
      "registry_ids": ["rtsp_24de803e"],
      "last_seen": "2026-12-26"
    }
  }
}
```

URLs and analytics ids are not stored.

An entry upgraded from v0.2.0 has no store. On the first load the registry
seeds itself from the device registry: every source device of the entry
(identifier `<entry_id>_<key>`) becomes a `Source` with that key, the
device's name, type `unknown`, no registry ids and `last_seen` set to today.
Discovery then attaches registry ids by name ([§6.2](#62-resolution)). Keys
are therefore exactly the v0.2.0 keys, and a v0.2.0 device whose source no
longer exists is cleaned up by the stale rule below instead of lingering.

### 6.5 Stale sources

A source is **present** when the latest successful listing or audio-level
frame contains it. A source that is not present and whose `last_seen` is more
than `STALE_SOURCE_DAYS` (7) days ago is removed from the registry and its
device is removed from the device registry. Removal runs only after a
successful listing. Users can delete the device of a non-present source
earlier ([§2.3](#23-setup-and-unload)).

### 6.6 Change notification

The registry sends `SIGNAL_SOURCES` ([§7.5](#75-signals)) when a source is
added, renamed or removed. Platforms add entities for new keys when it
fires.

## 7. Runtime and coordinator

### 7.1 Runtime data

```python
@dataclass(slots=True)
class BirdNetGoRuntime:
    client: BirdNetGoClient
    coordinator: BirdNetGoCoordinator
    sources: SourceRegistry


type BirdNetGoConfigEntry = ConfigEntry[BirdNetGoRuntime]
```

Nothing is stored in `hass.data[DOMAIN]` per entry. Module-level state that
is not per entry (the media cache, the frontend registration count) lives
under `hass.data` with a `HassKey`.

### 7.2 Polling

`BirdNetGoCoordinator(DataUpdateCoordinator[CoordinatorData])` with
`update_interval = SCAN_INTERVAL` (300 s), `config_entry=entry`, and a
request debouncer of `REFRESH_COOLDOWN` (15 s, `immediate=False`).

Each refresh runs the tiers that are due:

| Tier | Due | Requests |
|---|---|---|
| fast | every refresh | `species_daily()` for today; `source_counts(today, today)` (privileged modes) |
| health | at most every 60 s | `health()` |
| slow | every 30 min, on the first refresh, when the server date changes, and when a new species is announced | `species_summary(week_start, today)`, `species_summary()` (all time), `daily_counts(week_start, today)`, `sun(today)`, `audio_sources()` (privileged modes), the guest re-probe ([§3.3](#33-staying-signed-in)) |
| backfill | first refresh and after each detection-stream reconnect | `recent_detections(50)` |

- "Today" is the **server's** date: `(utcnow + health.utc_offset).date()`.
  If `health.timestamp` is missing or has no offset, Home Assistant's
  configured time zone is used instead. `week_start` is today minus 6 days,
  so "week" always means the last seven days including today.
- A failing `health()` or `species_daily()` raises `UpdateFailed`. Any other
  failing request keeps its previous value and is logged at debug level.
- Passing date ranges to `species_summary` is what fixes the v0.2.0 bug where
  "this week" showed all-time counts.

```python
@dataclass(frozen=True, slots=True)
class CoordinatorData:
    health: Health
    server_date: date
    started_at: datetime | None
    species_today: tuple[DailySpecies, ...]  # count > 0, most first
    species_week: tuple[SpeciesSummary, ...]  # count > 0
    species_all: tuple[SpeciesSummary, ...]
    daily_counts: tuple[DailyCount, ...]  # 7 days, oldest first, zero-filled
    source_counts_today: Mapping[str, int]  # source key → detections
    sun: SunTimes | None
```

Derived values, as properties of `CoordinatorData`:

| Property | Definition |
|---|---|
| `detections_today` | sum of `species_today[].count` |
| `species_today_count` | `len(species_today)` |
| `detections_week` | sum of `daily_counts[].count` |
| `species_week_count` | `len(species_week)` |
| `species_total` | `len(species_all)` |
| `hourly_today` | element-wise sum of `species_today[].hourly_counts` |
| `top_species_today` | first of `species_today`, or `None` |
| `new_species_today` | rows of `species_today` with `first_seen_today` |
| `last_new_species` | the row of `species_all` with the greatest `first_heard` |
| `first_seen` | mapping scientific name → `species_all[].first_heard` |

**`started_at` is held steady.** It is recomputed from each `health()` as
`timestamp - uptime_seconds`, but the stored value is replaced only when the
new one differs by more than 60 s (the server restarted). Otherwise poll
jitter would rewrite the sensor every five minutes.

### 7.3 Push state

Kept on the coordinator, outside `data`, and updated from the streams:

```python
latest: Detection | None
recent: deque[Detection]  # newest first, maxlen 50
last_by_source: dict[str, Detection]  # source key → latest detection
pending: tuple[PendingDetection, ...]
audio_levels: dict[str, AudioLevel]  # source key → last flushed window
stream_connected: bool
audio_stream_connected: bool | None  # None when audio levels are off
image_credits: dict[str, BirdImage]  # scientific name → credit, LRU 500
```

Handling one `StreamDetection`:

1. Drop it if its `id` was already handled (an LRU of 256 ids, shared with
   backfill).
2. Drop it if `confidence < min_confidence` ([§8.5](#85-options)).
3. Resolve and observe the source ([§6.2](#62-resolution)).
4. Update `latest`, `recent`, `last_by_source`, `image_credits`.
5. Decide `is_new` ([§7.4](#74-the-new-species-rule)).
6. Fire the bus events and send `SIGNAL_DETECTION` ([§9.6](#96-bus-events),
   [§7.5](#75-signals)).
7. Request a refresh (`async_request_refresh`): the debouncer turns a burst
   of detections into one fast-tier refresh at most every 15 s.

Backfill folds `recent_detections()` into `recent` and `last_by_source`
without firing anything: it fills gaps (first start, a stream outage) and
never overwrites a newer pushed detection. The `min_confidence` floor
applies to it too.

`StreamPending` replaces `pending` and sends `SIGNAL_PENDING`. Entities
ignore pending detections; only the WebSocket subscription forwards them.

**Audio levels.** Frames arrive about 16 times a second. The coordinator
keeps two accumulators per source key, each holding the peak level and a
latched clipping flag:

- the *entity window*, flushed every `audio_level_interval` seconds into
  `audio_levels`, then `SIGNAL_AUDIO_LEVEL` with the keys that changed;
- the *live window*, flushed every `LIVE_LEVELS_INTERVAL` (0.5 s) to
  callbacks registered with
  `coordinator.async_subscribe_live_levels(callback) -> unsubscribe`. Its
  timer runs only while at least one callback is registered.

With `audio_level_interval = 0`, or in `guest` mode, the audio-level stream
is not opened and `audio_stream_connected` is `None`.

### 7.4 The new-species rule

A pushed detection announces a new species when all of these hold:

1. `detection.is_new_species is True` (upstream `isNewSpecies`).
2. `detection.days_since_first_seen` is `None` or `0`. Upstream omits the
   field when it is zero, so absence never blocks; a positive value means the
   server is describing history, not a first today.
3. The species has not been announced yet on the current server date, per
   entry. The announced set is seeded at the first refresh with every species
   already in today's `species_daily`, so a restart never re-announces, and
   it is cleared when the server date changes.

v0.2.0 tested `daysSinceFirstSeen == 0`, which can never be true for a
present field. That test must not reappear anywhere.

When the rule holds, `is_new` is true for that detection: the hub and source
event entities fire `new_species`, `birdnet_go_new_species` fires on the bus,
and the slow tier is marked due. Every later detection of that species on the
same day is an ordinary `detection`, although its payload still carries
`is_new_species: true`.

`DailySpecies.first_seen_today` ([§4.4](#44-analytics)) is the polled
equivalent and drives the "new species today" count. The
`is_new_species` flag of `analytics/species/daily` alone is not enough: it
stays true for the server's whole "new species" window.

### 7.5 Signals

Dispatcher signals, formatted with the entry id. Callbacks run in the event
loop.

| Constant | Signal | Arguments |
|---|---|---|
| `SIGNAL_DETECTION` | `birdnet_go_detection_{entry_id}` | `detection: Detection, source_key: str \| None, is_new: bool` |
| `SIGNAL_STREAM_STATE` | `birdnet_go_stream_state_{entry_id}` | none; read the coordinator |
| `SIGNAL_AUDIO_LEVEL` | `birdnet_go_audio_level_{entry_id}` | `changed: frozenset[str]` (source keys) |
| `SIGNAL_PENDING` | `birdnet_go_pending_{entry_id}` | none |
| `SIGNAL_SOURCES` | `birdnet_go_sources_{entry_id}` | none |

Polled data changes reach listeners through the coordinator's own
`async_add_listener`.

## 8. Config entry, flows and options

### 8.1 Version 2 schema

`VERSION = 2`, `MINOR_VERSION = 1`.

`entry.data`:

| Key | Type | Notes |
|---|---|---|
| `url` | `str` | Normalised base URL, no trailing slash, may include a path: `http://birdnet.example:8080`, `https://birdnet.example/birdnet` |
| `verify_ssl` | `bool` | Default `true` |
| `password` | `str` | Present only when the user supplied one |

`entry.options`: see [§8.5](#85-options).

`entry.unique_id` is `<host>:<port><path>`: lower-case host, explicit port
(the scheme's default when the URL has none), base path without a trailing
slash. `http://birdnet.example:8080` gives `birdnet.example:8080`, the same
string v0.2.0 produced, so migrated entries keep their unique id.

**URL normalisation** (`config_flow.normalize_url`): trim; if there is no
scheme, assume `http://` and, if there is also no port, port `8080`; reject
anything but `http`/`https`, any user info, query or fragment; lower-case the
host; strip trailing slashes and a trailing `/ui`. Invalid input gives the
form error `invalid_url`.

### 8.2 Migration from version 1

`migration.async_migrate_entry(hass, entry)`:

| v1 `data` | v2 |
|---|---|
| `host`, `port`, `ssl` | `url = f"{'https' if ssl else 'http'}://{host}:{port}"` |
| `verify_ssl` | `verify_ssl` |
| `token` | dropped; it is never sent again |
| `min_confidence` (if it was stored in `data`) | moved to `options` unless already there |

`options` are kept. `unique_id` is rewritten in the current form (lower-case
host) unless another entry already has that id. The entry title is set to
`BirdNET-Go` when this is the only BirdNET-Go entry, so the hub device keeps
its v0.2.0 name once devices are named after the entry title.

The migration also removes the entity with unique id `<entry_id>_uptime`
from the entity registry; `started` replaces it ([§9.2](#92-hub-entities)).

Entries newer than version 2 return `False`. A migrated entry whose server
now needs a password fails setup with `ConfigEntryAuthFailed` and the user is
asked for the password.

### 8.3 Config flow

| Step | Fields | Next |
|---|---|---|
| `user` | `url` (text), `verify_ssl` (boolean, default on) | probe |
| `credentials` | `password` | create entry |
| `reauth_confirm` | `password` | update and reload |
| `reconfigure` | `url`, `verify_ssl`, `password` (optional) | update and reload |

After `user`, the flow normalises the URL, sets the unique id, aborts with
`already_configured` on a duplicate, then calls `client.async_probe()`:

| Probe result | Flow |
|---|---|
| `accessAllowed: true` | create the entry (mode `open`) |
| `accessAllowed: false`, `basicEnabled: true` | `credentials`. The password is required when `privateMode` is true. When it is false the field is optional and the step explains that leaving it empty gives limited guest access ([§3.1](#31-modes)). |
| `accessAllowed: false`, `basicEnabled: false`, `privateMode: true` | abort `oauth_only` |
| `accessAllowed: false`, `basicEnabled: false`, `privateMode: false` | create the entry (mode `guest`) |

Before creating an entry the flow runs `async_connect()` and `health()` with
the entered values, so a created entry is known to work.

Form errors: `invalid_url`, `cannot_connect`, `timeout`, `ssl_error`,
`not_birdnet_go` (`app/config` is missing or is not the expected JSON),
`invalid_auth`, `rate_limited`, `unknown`.
Aborts: `already_configured`, `oauth_only`, `reauth_successful`,
`reconfigure_successful`.

The entry title is `BirdNET-Go` for the first entry and
`BirdNET-Go (<host>)` for later ones.

`reauth_confirm` validates the password with `async_connect()` and uses
`async_update_reload_and_abort`. `reconfigure` validates the same way; if the
unique id changes and belongs to another entry it aborts with
`already_configured`, otherwise it updates the unique id with the data. The
stored password is never put into the form: an empty field keeps it, and the
`remove_password` checkbox (shown when one is stored) removes it.

### 8.4 Reloads

Options and title changes reload the entry through the update listener.
Reauth and reconfigure reload it themselves, so the listener ignores changes of
the connection data. Runtime access-mode changes
reload the entry ([§3.3](#33-staying-signed-in)). Nothing else does.

### 8.5 Options

One step, `init`:

| Key | Type | Default | Form control | Effect |
|---|---|---|---|---|
| `excluded_sources` | `list[str]` (source keys) | `[]` | Multi-select "Sources to monitor" listing every known source, all selected except the excluded ones; hidden in `guest` mode or when no source is known | Excluded sources get no device and no entities; a device that already exists is removed at the reload. They still count in hub totals and can appear as a detection's source. |
| `min_confidence` | `float` 0–1 | `0.0` | Slider 0–100 %, step 1 | Detections below the floor are dropped from pushed state, events, the recent list and `birdnet_go/detections`. Server-side counts are not filtered. |
| `audio_level_interval` | `int` seconds, 0–300 | `10` | Number box | How often the sound level and clipping entities update. `0` switches the audio-level stream and both entities off. |
| `register_cards` | `bool` | `true` | Toggle | Load the card bundle into the frontend ([§15.4](#154-serving-and-registering-the-bundle)) |

Storing exclusions rather than inclusions means a source added to BirdNET-Go
later appears without another visit to the options.

## 9. Entities and events

All entities set `_attr_has_entity_name = True` and a `translation_key` equal
to their key. No entity sets a hardcoded name or icon: names come from
`strings.json`, icons from `icons.json`. Descriptions are frozen
`EntityDescription` subclasses with a `value_fn`.

### 9.1 Unique ids and devices

| | Hub | Source |
|---|---|---|
| Device identifier | `(DOMAIN, entry_id)` | `(DOMAIN, f"{entry_id}_{source_key}")` |
| Device name | entry title | `Source.name` |
| Manufacturer / model | `BirdNET-Go` / `BirdNET-Go` | `BirdNET-Go` / by type, below |
| Other | `sw_version = health.version`, `configuration_url = entry url` | `via_device = (DOMAIN, entry_id)` |
| Unique id | `f"{entry_id}_{key}"` | `f"{entry_id}_{source_key}_{key}"` |

These are the v0.2.0 formats. A registry test in B2 loads a v0.2.0 entity
registry fixture and asserts that, after setup, every pre-existing entity
except `uptime` still has its entity id and unique id.

Source device model by `Source.type`: `rtsp` "RTSP stream", `http` "HTTP
stream", `hls` "HLS stream", `rtmp` "RTMP stream", `udp` "UDP stream",
`audio_card` "Sound card", anything else "Audio source".

Hub and source unique ids share one namespace per platform, so a new key must
not make `<source_key>_<source entity key>` equal to a hub entity key. Today no
source entity key is a suffix of a different hub key, which guarantees it; keep
it that way when adding keys.

### 9.2 Hub entities

Sensors:

| Key | Name (en) | Value | Class, unit | Category |
|---|---|---|---|---|
| `species_today` | Species today | `species_today_count` | measurement | – |
| `species_week` | Species this week | `species_week_count` | measurement | – |
| `species_total` | Species all time | `species_total` | measurement | – |
| `detections_today` | Detections today | `detections_today` | measurement | – |
| `new_species_today` | New species today | `len(new_species_today)` | measurement | – |
| `last_detection` | Last detection | `latest.common_name` | – | – |
| `top_species_today` *(new)* | Top species today | `top_species_today.common_name` | – | – |
| `last_new_species` *(new)* | Last new species | `last_new_species.common_name` | – | – |
| `cpu_usage` | CPU usage | `health.cpu_percent`, 1 decimal | measurement, `%` | diagnostic |
| `memory_usage` | Memory usage | `health.memory_used_percent`, 1 decimal | measurement, `%` | diagnostic |
| `disk_free` | Disk free | `health.disk_free_gb`, 2 decimals | `data_size`, measurement, `GB` | diagnostic |
| `disk_used` *(new)* | Disk used | `health.disk_used_percent`, 1 decimal | measurement, `%` | diagnostic |
| `started` *(new, replaces `uptime`)* | Started | `started_at` | `timestamp` | diagnostic |
| `version` | Version | `health.version` | – | diagnostic |
| `database_status` | Database status | `health.database_status` | – | diagnostic |

Binary sensors:

| Key | Name (en) | On when | Class | Category |
|---|---|---|---|---|
| `online` | Online | the last refresh succeeded and `health.status == "healthy"` | connectivity | – |
| `stream_connected` | Detection stream | `coordinator.stream_connected` | connectivity | diagnostic |

`online` and `stream_connected` stay available when the server is down, so
they can report `off`. Every other hub entity follows the coordinator.

Event: `detection` ("Detection"), [§9.5](#95-event-entities).
Images: `last_detection_image` ("Last detection"), `last_spectrogram`
("Last spectrogram", disabled by default), [§9.4](#94-image-entities).

### 9.3 Source entities

| Platform | Key | Name (en) | Value | Class, unit | Category |
|---|---|---|---|---|---|
| sensor | `last_species` | Last species | `last_by_source[key].common_name` | – | – |
| sensor | `last_confidence` | Last confidence | confidence × 100, 1 decimal | measurement, `%` | – |
| sensor | `last_heard` | Last heard | `detected_at` | `timestamp` | – |
| sensor | `detections_today` *(new)* | Detections today | `source_counts_today.get(key, 0)` | measurement | – |
| sensor | `sound_level` | Sound level | `audio_levels[key].level` | measurement, `%`, 0 decimals | – |
| binary_sensor | `recently_active` | Recently active | a detection within `SOURCE_ACTIVE_WINDOW` (30 min) | sound | – |
| binary_sensor | `audio_clipping` | Audio clipping | `audio_levels[key].clipping` | problem | diagnostic |
| event | `detection` | Detection | [§9.5](#95-event-entities) | – | – |
| image | `last_detection_image` | Last detection | [§9.4](#94-image-entities) | – | – |
| image | `last_spectrogram` | Last spectrogram | disabled by default | – | – |

Rules:

- Entities are created for every source in the registry that is not
  excluded, at setup and whenever `SIGNAL_SOURCES` fires. A sound card listed
  by `audio_sources()` therefore has a device before it has ever produced a
  detection.
- `sound_level` and `audio_clipping` exist only when
  `audio_level_interval > 0`, and are available only while
  `audio_stream_connected` is true.
- `recently_active` re-evaluates when a detection arrives and when its
  30-minute window ends (a scheduled callback), not only on polls.
- In `guest` mode no source entities are created; ones left from an earlier
  mode are unavailable.

### 9.4 Image entities

Image entities return bytes fetched with `client.media()`
([§5.1](#51-birdnetgoclient)), so they work from outside the LAN and in
notifications. They do not use the proxy's cache: `ImageEntity` keeps the
last image itself and fetches again only when `image_last_updated` changes.
Bodies larger than `MEDIA_CACHE_ITEM_BYTES` are refused. `last_detection_image` serves the species photo of the
relevant latest detection (hub: `latest`; source: `last_by_source[key]`);
`last_spectrogram` serves its spectrogram. `image_last_updated` is that
detection's `detected_at`. While the server answers `503` the entity keeps
its previous image.

### 9.5 Event entities

One `event` entity per hub and per source, key `detection`, with
`event_types = ["detection", "new_species", "new_this_year",
"new_this_season"]`.

- A pushed detection that passes the confidence floor fires exactly one
  event on the hub entity and one on its source's entity (if the source is
  known and not excluded): `new_species` when `is_new`
  ([§7.4](#74-the-new-species-rule)), otherwise `new_this_year`,
  `new_this_season` or `detection`.
- The stream does not carry the year and season flags. The first detection of
  each species on a server date (species already heard today at setup do not
  count) is therefore looked up by id in `detections/recent` before firing:
  `new_this_year` when `isNewThisYear` and `daysThisYear` is absent or 0, then
  `new_this_season` by the same rule. A failed lookup fires `detection`.
  Events keep their arrival order. The bus events are not delayed.
- So "any detection" is any state change of the entity, and "first time
  ever" is `event_type == new_species`.
- Backfilled detections never fire.

Event data (also the entity's attributes after firing):

| Key | Type |
|---|---|
| `detection_id` | int |
| `common_name`, `scientific_name` | str |
| `species_code` | str or null |
| `confidence` | float 0–1 |
| `source`, `source_key` | str or null |
| `detected_at` | ISO 8601 string |
| `is_new_species` | bool |
| `days_since_first_seen` | int or null |

### 9.6 Bus events

Both v0.2.0 events keep firing with their v0.2.0 keys, plus three new ones.

- `birdnet_go_detection`: every pushed detection that passes the floor.
- `birdnet_go_new_species`: additionally, when `is_new`.

```yaml
entry_id: 01JF0000000000000000000000   # new
source: Front Yard                     # null in guest mode
source_key: front_yard                 # null in guest mode
common_name: American Crow
scientific_name: Corvus brachyrhynchos
species_code: amecro
confidence: 0.84
detection_id: 84998
timestamp: "2026-12-26T09:40:53-08:00" # detected_at
detected_at: "2026-12-26T09:40:53-08:00" # new, same value
is_new_species: false                  # new
days_since_first_seen: 163             # null when unknown or zero
days_this_year: null                   # null on pushed detections
days_this_season: null
current_season: null
```

### 9.7 Attributes

Attributes are small and scalar. Lists exist only where templates
plausibly need them, and those are excluded from the recorder with
`_unrecorded_attributes`.

| Entity | Attributes | Unrecorded |
|---|---|---|
| `species_today` | `detections` (int), `species` (list, at most 50 rows of `{species, scientific_name, count, last, conf, new}`, the v0.2.0 row shape) | `species` |
| `species_week` | `species` (same rows without `new`, at most 50) | `species` |
| `new_species_today` | `species` (list of common names) | `species` |
| `last_detection`, `last_species` | `scientific_name`, `species_code`, `confidence` (percent), `source`, `source_key`, `detection_id`, `detected_at`, `is_new_species`, `days_since_first_seen`, `verified` | – |
| `top_species_today` | `scientific_name`, `count` | – |
| `last_new_species` | `scientific_name`, `first_seen` | – |
| `online` | `status` | – |
| `recently_active` | `source_type` | – |

Removed from v0.2.0, and why:

| Removed | Replacement |
|---|---|
| `thumbnail_url`, `spectrogram_url`, `clip_url` (pointed at the BirdNET-Go server, so they only worked on its LAN) | image entities, the cards, the media proxy |
| `image_attribution`, `image_license` | shown by the cards |
| `stream_url`, `enabled`, `models` on `recently_active` (`stream_url` can contain credentials) | `source_type` |
| `timestamp` on detection sensors | `detected_at` |
| `days_this_year`, `days_this_season`, `current_season` (absent on pushed detections) | bus event data, when known |
| `environment`, `build_date` on `online` | diagnostics |
| `sensor.*_uptime` (seconds, rewritten every poll) | `sensor.*_started` (timestamp) |

## 10. WebSocket API

The cards' only data source. Types:
[`frontend/src/types/contract.ts`](../frontend/src/types/contract.ts).

### 10.1 Conventions

- Command types are `birdnet_go/<name>`. Any authenticated Home Assistant
  user may call them; none needs admin rights and none changes anything.
- **Entry selection.** Every command accepts `entry_id`. When it is left out
  and exactly one BirdNET-Go entry is loaded, that entry is used. Otherwise
  the command fails with `entry_required`.
- **Shapes.** Every documented key is always present; missing data is
  `null`. Keys are snake_case. Confidence is a fraction from 0 to 1; values
  ending in `_percent` are 0–100.
- **Times.** Timestamps are RFC 3339 strings with an offset. Dates are
  `YYYY-MM-DD` in the server's time zone; "today" is `summary.date`.
- **Media.** `MediaPath` values are unsigned Home Assistant paths. Exchange
  them with `birdnet_go/media/sign` before putting them in `src`
  ([§11.2](#112-authentication-and-signing)).
- **Guest mode.** `sources` is `[]`, every `Detection.source` is `null`, and
  the `source` filter of `birdnet_go/detections` fails with `not_supported`.
- **Confidence floor.** Detection lists honour the `min_confidence` option;
  counts do not ([§8.5](#85-options)).
- Messages are validated with voluptuous; extra keys are rejected
  (`invalid_format`).

Errors use Home Assistant's envelope:

```json
{"id": 12, "type": "result", "success": false,
 "error": {"code": "entry_required", "message": "Several BirdNET-Go servers are configured; pass entry_id."}}
```

| Code | When |
|---|---|
| `entry_required` | `entry_id` left out and more than one entry is loaded |
| `not_found` | no entry with that id, or no BirdNET-Go entry exists |
| `not_loaded` | the entry exists but is not loaded |
| `unavailable` | BirdNET-Go could not be reached or returned an error |
| `auth_failed` | BirdNET-Go rejected the stored credentials |
| `unknown_source` | `source` is not a source key of this entry |
| `not_supported` | the request needs source names and the entry is in guest mode |
| `invalid_format` | schema validation failed (raised by Home Assistant) |
| `unknown_error` | anything else; details are in the Home Assistant log |

### 10.2 Shared objects

`Detection`:

```json
{
  "id": 84998,
  "detected_at": "2026-12-26T09:40:53-08:00",
  "begin_time": "2026-12-26T09:40:42-08:00",
  "end_time": "2026-12-26T09:41:11-08:00",
  "species": {
    "scientific_name": "Corvus brachyrhynchos",
    "common_name": "American Crow",
    "species_code": "amecro",
    "image": "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos",
    "image_credit": {
      "author": "Adam Jackson",
      "license": "CC0 1.0 Universal",
      "license_url": "https://creativecommons.org/publicdomain/zero/1.0/",
      "provider": "avicommons"
    }
  },
  "confidence": 0.84,
  "source": {"key": "front_yard", "name": "Front Yard"},
  "verified": "unverified",
  "locked": false,
  "is_new_species": false,
  "days_since_first_seen": 163,
  "media": {
    "spectrogram": "/api/birdnet_go/01JF0000000000000000000000/media/spectrogram/84998",
    "audio": "/api/birdnet_go/01JF0000000000000000000000/media/audio/84998"
  }
}
```

- `species.image_credit` comes from `coordinator.image_credits`
  ([§7.3](#73-push-state)); it is `null` for species not yet seen on the live
  stream since the entry loaded.
- `media.spectrogram` and `media.audio` are `null` when `has_clip` is false.
- `species.image` is `null` when the scientific name is not one the media
  proxy accepts ([§11.1](#111-routes)), so the frontend shows its placeholder.
- `verified` is `null` when the server did not send it.

`SpeciesStats` (a row of any species list):

```json
{
  "species": {"scientific_name": "Corvus brachyrhynchos", "common_name": "American Crow",
              "species_code": "amecro",
              "image": "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos",
              "image_credit": null},
  "count": 48,
  "max_confidence": 0.99,
  "avg_confidence": null,
  "first_heard": "2026-12-26T06:12:40-08:00",
  "last_heard": "2026-12-26T09:42:58-08:00",
  "hourly_counts": [0,0,0,0,0,0,11,22,5,10,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
  "first_seen": "2026-07-16T17:13:57-07:00",
  "is_new": false
}
```

| Field | Single day (`species/daily`) | Range (`species/summary`) |
|---|---|---|
| `first_heard`, `last_heard` | the date plus `first_heard` / `latest_heard`, in the server's offset | as returned |
| `avg_confidence` | `null` | as returned |
| `hourly_counts` | 24 numbers | `null` |
| `first_seen` | `CoordinatorData.first_seen[scientific_name]`, else `null` | same |
| `is_new` | `first_seen_today` for today; for another date or a range, `first_seen` falls inside the period; for `all`, within the last 7 days | same |

### 10.3 `birdnet_go/entries`

Lists every BirdNET-Go config entry, loaded or not. Used by card editors and
the dashboard strategy.

```json
{"id": 1, "type": "birdnet_go/entries"}
```

```json
{
  "entries": [
    {"entry_id": "01JF0000000000000000000000", "title": "BirdNET-Go",
     "loaded": true, "access_mode": "password", "version": "20260716"}
  ]
}
```

### 10.4 `birdnet_go/subscribe`

One subscription carries everything a dashboard of cards needs for one
server. The frontend store opens one per entry and shares it between cards
([§15.2](#152-data-store)).

```json
{"id": 2, "type": "birdnet_go/subscribe", "entry_id": "01JF0000000000000000000000",
 "levels": true, "pending": false}
```

`levels` and `pending` default to `false`.

The server answers with a result of `null`, then sends events with the same
`id`. The first event is always a `snapshot`:

```json
{"id": 2, "type": "event", "event": {
  "type": "snapshot",
  "snapshot": {
    "entry": {
      "entry_id": "01JF0000000000000000000000",
      "title": "BirdNET-Go",
      "access_mode": "password",
      "device_id": "5f2b8c1d9a7e4f60b3c2d1e0f9a8b7c6"
    },
    "server": {
      "online": true,
      "stream_connected": true,
      "audio_stream_connected": true,
      "version": "20260716",
      "build_date": "2026-07-16T20:04:17Z",
      "database_status": "connected",
      "started_at": "2026-12-16T02:15:27-08:00",
      "cpu_percent": 12.4,
      "memory_percent": 36.1,
      "disk_used_percent": 80.2,
      "disk_free_gb": 9.18,
      "disk_total_gb": 48.91,
      "last_update": "2026-12-26T09:44:43-08:00",
      "error": null
    },
    "summary": {
      "date": "2026-12-26",
      "detections_today": 162,
      "species_today": 8,
      "detections_week": 1542,
      "species_week": 21,
      "species_total": 64,
      "new_species_today": [],
      "top_species_today": {
        "species": {"scientific_name": "Corvus brachyrhynchos", "common_name": "American Crow",
                    "species_code": "amecro",
                    "image": "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos",
                    "image_credit": null},
        "count": 48
      },
      "last_new_species": {
        "species": {"scientific_name": "Chordeiles minor", "common_name": "Common Nighthawk",
                    "species_code": "comnig",
                    "image": "/api/birdnet_go/01JF0000000000000000000000/media/species/Chordeiles%20minor",
                    "image_credit": null},
        "first_seen": "2026-07-22T09:24:26-07:00"
      }
    },
    "latest": {"id": 84998, "…": "a Detection, §10.2"},
    "recent": [{"id": 84998, "…": "Detection objects, newest first, at most 20"}],
    "species_today": [{"count": 48, "…": "SpeciesStats objects with hourly_counts, most detections first"}],
    "activity": {
      "days": [
        {"date": "2026-12-20", "count": 303}, {"date": "2026-12-21", "count": 99},
        {"date": "2026-12-22", "count": 199}, {"date": "2026-12-23", "count": 271},
        {"date": "2026-12-24", "count": 293}, {"date": "2026-12-25", "count": 215},
        {"date": "2026-12-26", "count": 162}
      ],
      "hourly_today": [0,0,0,0,0,0,18,41,39,64,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
      "sun": {"date": "2026-12-26", "civil_dawn": 390, "sunrise": 420, "sunset": 1080, "civil_dusk": 1110}
    },
    "sources": [
      {
        "key": "front_yard",
        "name": "Front Yard",
        "type": "rtsp",
        "device_id": "0a1b2c3d4e5f60718293a4b5c6d7e8f9",
        "present": true,
        "active": true,
        "last_detection": {"id": 84998, "…": "a Detection"},
        "detections_today": 61,
        "level": 34,
        "clipping": false
      }
    ]
  }
}}
```

(The `"…"` entries stand for the objects of [§10.2](#102-shared-objects);
real messages contain them in full.)

`sources` lists the monitored sources: sources excluded in the options are
left out, as they have no device or entities.

Later events:

**`update`** carries the sections that changed. A section is a top-level key
of the snapshot. The client replaces each listed key wholesale and never
deep-merges:

```json
{"id": 2, "type": "event", "event": {
  "type": "update",
  "changes": {
    "latest": {"id": 85001, "…": "a Detection"},
    "recent": [{"id": 85001, "…": "the whole list again"}],
    "sources": [{"key": "front_yard", "…": "the whole list again"}]
  }
}}
```

| Trigger | Sections that may change |
|---|---|
| A pushed detection | `latest`, `recent`, `sources` |
| A coordinator refresh | `server`, `summary`, `species_today`, `activity`, `sources` |
| A stream connects or drops, or the server goes offline | `server` |
| The entity audio window flushes | `sources` |
| The source registry changes | `sources` |

The handler compares each section with what it last sent on that
subscription and sends only those that differ. Triggers in the same
event-loop turn are coalesced into one `update`. When the server is offline
the data sections keep their last values and only `server` changes.

**`levels`** (only with `levels: true`), every 0.5 s while any level is
known. Keys are source keys:

```json
{"id": 2, "type": "event", "event": {
  "type": "levels",
  "levels": {"deck": {"level": 12, "clipping": false},
             "front_yard": {"level": 47, "clipping": false}}
}}
```

**`pending`** (only with `pending: true`), each time BirdNET-Go publishes
its list of in-progress detections, and once right after the snapshot when
that list is not empty. The list is complete each time and may be empty:

```json
{"id": 2, "type": "event", "event": {
  "type": "pending",
  "pending": [{
    "species": {"scientific_name": "Corvus brachyrhynchos", "common_name": "American Crow",
                "species_code": null,
                "image": "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos",
                "image_credit": null},
    "source": {"key": "front_yard", "name": "Front Yard"},
    "status": "active",
    "first_detected": "2026-12-26T09:40:55-08:00",
    "last_updated": "2026-12-26T09:40:59-08:00",
    "hit_count": 2
  }]
}}
```

**`closed`** is the last event of a subscription whose entry was unloaded
or removed. The server then drops the subscription:

```json
{"id": 2, "type": "event", "event": {"type": "closed", "reason": "unloaded"}}
```

`reason` is `unloaded` (reload, options change, disable) or `removed`.
Updates stop as soon as the unload starts. Home Assistant unloads an entry
before removing it, so `closed` is sent when what follows the unload is
known: the removal (`removed`), a new setup (`unloaded`), or nothing within
2 seconds (`unloaded`). After `unloaded` the store subscribes again with
backoff
([§15.2](#152-data-store)); a new subscription starts with a new `snapshot`.

Implementation notes for B6: register the unsubscribe function in
`connection.subscriptions[msg["id"]]`; attach to `SIGNAL_DETECTION`,
`SIGNAL_STREAM_STATE`, `SIGNAL_AUDIO_LEVEL`, `SIGNAL_SOURCES`, the
coordinator listener, and (when asked) `SIGNAL_PENDING` and
`async_subscribe_live_levels`; follow `SIGNAL_CONFIG_ENTRY_CHANGED` to send
`closed` (a dispatcher connection, unlike `entry.async_on_unload`, is
released when the client unsubscribes). Serialisers live in `websocket_api.py` and are the single place
where models become contract JSON; services reuse them where shapes match.

### 10.5 `birdnet_go/species`

A species list for a period.

```json
{"id": 3, "type": "birdnet_go/species", "period": "week", "limit": 50}
```

| Field | Type | Default | Notes |
|---|---|---|---|
| `period` | `"today"`, `"week"`, `"all"` | `"today"` | Ignored when dates are given |
| `start_date`, `end_date` | date | – | Inclusive; both or neither |
| `limit` | 1–500 | all | Top N by count |

```json
{
  "period": "week",
  "start_date": "2026-12-20",
  "end_date": "2026-12-26",
  "species": [{"count": 552, "…": "SpeciesStats, most detections first"}],
  "species_count": 21,
  "detections": 1542
}
```

- `today`, `week` and `all` are answered from coordinator data, with no
  request to BirdNET-Go.
- Custom dates request `species_daily(date)` when both dates are equal and
  `species_summary(start, end)` otherwise. Results are cached for 60 s per
  (entry, range).
- `period` in the response is `"custom"` for dated requests; `start_date`
  and `end_date` are `null` for `all`.
- `species_count` and `detections` describe the whole period, before `limit`.

### 10.6 `birdnet_go/detections`

A page of detections, newest first.

```json
{"id": 4, "type": "birdnet_go/detections", "species": "Corvus brachyrhynchos",
 "limit": 5, "offset": 0}
```

| Field | Type | Default | Notes |
|---|---|---|---|
| `limit` | 1–100 | 20 | |
| `offset` | ≥ 0 | 0 | |
| `species` | string | – | Scientific name |
| `source` | source key | – | `unknown_source` if not in the registry; `not_supported` in guest mode |
| `start_date`, `end_date` | date | – | Inclusive; both or neither |
| `min_confidence` | 0–1 | – | The effective floor is the larger of this and the option |

```json
{
  "detections": [{"id": 85001, "…": "Detection objects"}],
  "total": 20478,
  "limit": 5,
  "offset": 0
}
```

Each call requests `client.detections()`; `source` is translated to the
source's current display name. `total` is BirdNET-Go's count.

### 10.7 `birdnet_go/activity/day`

Hour-by-hour activity for one date.

```json
{"id": 5, "type": "birdnet_go/activity/day", "date": "2026-12-25"}
```

```json
{
  "date": "2026-12-25",
  "total": 215,
  "hourly_totals": [0,0,0,0,0,0,21,58,49,40,12,9,4,2,0,3,11,6,0,0,0,0,0,0],
  "species": [{"count": 71, "…": "SpeciesStats with hourly_counts, most detections first"}],
  "sun": {"date": "2026-12-25", "civil_dawn": 390, "sunrise": 420, "sunset": 1080, "civil_dusk": 1110}
}
```

`date` defaults to today, which is answered from coordinator data. Other
dates request `species_daily(date)` and `sun(date)`, cached for 60 s (10
minutes for dates before today). A future date is `invalid_format`.

### 10.8 `birdnet_go/activity/range`

Detections per day.

```json
{"id": 6, "type": "birdnet_go/activity/range", "days": 30,
 "species": "Corvus brachyrhynchos"}
```

| Field | Type | Default | Notes |
|---|---|---|---|
| `days` | 1–90 | 7 | Days ending today; ignored when dates are given |
| `start_date`, `end_date` | date | – | Inclusive, at most 90 days; both or neither |
| `species` | string | – | Scientific name |

```json
{
  "start_date": "2026-11-27",
  "end_date": "2026-12-26",
  "days": [{"date": "2026-11-27", "count": 14}, {"date": "2026-11-28", "count": 0}],
  "total": 552
}
```

`days` is oldest first with one row per day; days BirdNET-Go did not return
are filled with zero. The default request (7 days, no species) is answered
from coordinator data; others are cached for 60 s.

### 10.9 `birdnet_go/media/sign`

Turns media paths into URLs an `<img>` or `<audio>` element can load.

```json
{"id": 7, "type": "birdnet_go/media/sign", "paths": [
  "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos",
  "/api/birdnet_go/01JF0000000000000000000000/media/spectrogram/84998"
]}
```

```json
{
  "urls": {
    "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos":
      "/api/birdnet_go/01JF0000000000000000000000/media/species/Corvus%20brachyrhynchos?authSig=eyJhbGciOi…",
    "/api/birdnet_go/01JF0000000000000000000000/media/spectrogram/84998":
      "/api/birdnet_go/01JF0000000000000000000000/media/spectrogram/84998?authSig=eyJhbGciOi…"
  },
  "expires_at": "2026-12-27T09:45:00-08:00"
}
```

`paths` holds 1 to 100 paths. Only paths that match the media route of a
loaded BirdNET-Go entry ([§11.1](#111-routes)) are signed; any other path is
left out of `urls` instead of failing the whole command, so one odd path
cannot blank a card. The frontend treats a missing path as missing media
(placeholder), not as an error. A request outside the schema (no paths, more
than 100, a path over 512 characters) still fails with `invalid_format`.
Signing rules are in [§11.2](#112-authentication-and-signing).

## 11. Media proxy

### 11.1 Routes

One `HomeAssistantView` in `http.py`, name `api:birdnet_go:media`,
`requires_auth = True`, `GET` only:

```text
/api/birdnet_go/{entry_id}/media/{kind}/{ident}
```

| `kind` | `ident` | Valid `ident` | Upstream request |
|---|---|---|---|
| `species` | scientific name, URL-encoded | 1–100 characters matching `^[A-Za-z][A-Za-z0-9 .'×-]*$` after decoding, with no leading or trailing space | `GET /api/v2/media/image/{name}` |
| `spectrogram` | detection id | `^[1-9][0-9]{0,17}$` | `GET /api/v2/spectrogram/{id}` |
| `audio` | detection id | `^[1-9][0-9]{0,17}$` | `GET /api/v2/media/audio?id={id}` |

Every pattern is applied with `re.fullmatch` (Python's `$` also matches
before a trailing newline). Runs of spaces inside a species name are
collapsed to one, and that normalised name is both the cache key and the name
sent upstream. `species_image_path_or_none()` returns `None` for a name that
would fail this check; the serializer uses it for `species.image`.

`http.py` exports the only functions that build these paths:

```python
class DetectionMediaPaths(NamedTuple):
    spectrogram: str | None
    audio: str | None


def species_image_path(entry_id: str, scientific_name: str) -> str: ...
def media_paths(entry_id: str, detection: Detection) -> DetectionMediaPaths:
    ...
    # both None when not detection.has_clip
```

The proxy can reach exactly three upstream routes, each built from a
validated component. No client-supplied path, query string or header other
than `Range` is forwarded upstream.

| Request | Response |
|---|---|
| No valid Home Assistant auth (no bearer token, no valid `authSig`) | `401`, from Home Assistant's auth layer |
| `entry_id` is not a loaded BirdNET-Go entry | `404` |
| Unknown `kind`, or `ident` fails validation | `400` |
| Upstream `404` | `404` |
| Upstream `503` (clip or image not ready) | `503` with upstream `Retry-After` (default `5`), `Cache-Control: no-store` |
| Upstream `401` | the client re-logs in once and retries ([§3.3](#33-staying-signed-in)); if that fails, `502` |
| Upstream timeout or connection error | `504` / `502` |
| Upstream content type not on the allow-list | `502` |

### 11.2 Authentication and signing

The view uses Home Assistant's own authentication: a bearer token (which
`hass.fetchWithAuth` sends) or a signed path. There is no custom token
scheme.

`birdnet_go/media/sign` calls
`homeassistant.components.http.auth.async_sign_path(hass, path, timedelta(hours=MEDIA_SIGN_HOURS))`
for each path. Inside a WebSocket command this signs with the calling
user's refresh token, so a signed URL stops working when that user's session
is revoked, when it expires (24 h), and when Home Assistant restarts.

To let the browser cache images, the same user asking for the same path gets
the same URL back while it has more than `MEDIA_SIGN_REUSE_HOURS` (12) left:
the command memoises `(refresh_token_id, path) → (url, expires)` in an LRU of
4096 entries. `expires_at` in the response is the earliest expiry among the
returned URLs.

Signed URLs work only for `GET`. They are same-origin relative URLs; the
frontend uses them as they are.

### 11.3 Response headers

| Kind | Allowed upstream content types | `Cache-Control` |
|---|---|---|
| `species` | `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif` | `private, max-age=86400` |
| `spectrogram` | `image/png`, `image/jpeg`, `image/webp` | `private, max-age=3600` |
| `audio` | `audio/wav`, `audio/x-wav`, `audio/wave`, `audio/mpeg`, `audio/mp4`, `audio/aac`, `audio/flac`, `audio/ogg`, `audio/opus`, `audio/webm` | `private, max-age=3600` |

Every response carries `X-Content-Type-Options: nosniff` and
`Content-Security-Policy: default-src 'none'; sandbox`. `image/svg+xml` and
`text/*` are never served: the proxy shares Home Assistant's origin.

Audio is streamed, never buffered whole. The request's `Range` header is
forwarded, and upstream `206`, `Content-Range`, `Accept-Ranges` and
`Content-Length` are passed back, so seeking works. Media requests send
`Accept-Encoding: identity`; if upstream compresses the body anyway, aiohttp
decodes it and the proxy drops `Content-Length` and `Content-Range`, which
describe the encoded bytes.

### 11.4 Cache

A process-wide LRU in `http.py` for `species` and `spectrogram` bodies:

- at most `MEDIA_CACHE_BYTES` (32 MiB) in total and `MEDIA_CACHE_ITEM_BYTES`
  (4 MiB) per item; larger bodies are streamed uncached;
- keyed by `(entry_id, kind, ident)`; species images live 24 h, spectrograms
  1 h;
- only `200` responses are cached;
- concurrent requests for the same key share one upstream fetch, and at most
  `MEDIA_CONCURRENCY` (4) upstream media requests run per entry. A streamed
  response gives up its slot once the upstream headers arrive, and audio has no
  total timeout (only a stall ends it), so slow listeners block nothing;
- at most `MEDIA_RELAYS` (8) streamed responses are relayed at once per
  entry; when all are busy the proxy answers `503` with `Retry-After: 5`, and
  each write to the listener must finish within `MEDIA_WRITE_TIMEOUT` (30 s)
  or the connection is dropped;
- entries are dropped when their config entry unloads.

The cache serves the proxy view only. Image entities fetch through the
client directly ([§9.4](#94-image-entities)).

## 12. Services

Three services, all read-only and all `SupportsResponse.ONLY`. Registered in
`async_setup`, so they exist even when no entry is loaded. v1.0 has no
service that changes anything on the server.

Common field: `config_entry_id` (config entry selector for `birdnet_go`),
optional when exactly one entry is loaded.

Failures raise `ServiceValidationError` with translation keys
`entry_required`, `entry_not_found`, `entry_not_loaded`, `unknown_source`,
`source_not_supported`, `invalid_date_range`; an unreachable server raises
`HomeAssistantError` with `server_unavailable`.

Response objects are flat and template-friendly. They contain no media
paths: automations use the image entities.

### 12.1 `birdnet_go.get_detections`

| Field | Type | Default |
|---|---|---|
| `limit` | 1–100 | 20 |
| `offset` | ≥ 0 | 0 |
| `species` | text (scientific or common name) | – |
| `source` | text (source key or display name) | – |
| `start_date`, `end_date` | date | – |
| `min_confidence` | 0–1 | – |

```yaml
detections:
  - id: 85001
    detected_at: "2026-12-26T09:42:58-08:00"
    common_name: American Crow
    scientific_name: Corvus brachyrhynchos
    species_code: amecro
    confidence: 0.95
    source: Front Yard
    source_key: front_yard
    verified: unverified
    locked: false
    is_new_species: false
    days_since_first_seen: 163
total: 84997
limit: 20
offset: 0
```

### 12.2 `birdnet_go.get_daily_summary`

| Field | Type | Default |
|---|---|---|
| `date` | date | today (server date) |

```yaml
date: "2026-12-26"
detections: 162
species_count: 8
hourly_counts: [0, 0, 0, 0, 0, 0, 18, 41, 39, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
sunrise: "07:00"      # server-local HH:MM, null when unknown
sunset: "18:00"
species:
  - common_name: American Crow
    scientific_name: Corvus brachyrhynchos
    species_code: amecro
    count: 48
    max_confidence: 0.99
    first_heard: "2026-12-26T06:12:40-08:00"
    last_heard: "2026-12-26T09:42:58-08:00"
    hourly_counts: [0, 0, 0, 0, 0, 0, 11, 22, 5, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    is_new: false
```

### 12.3 `birdnet_go.get_species_summary`

| Field | Type | Default |
|---|---|---|
| `start_date`, `end_date` | date; both or neither | all time |
| `limit` | 1–500 | 100 |

```yaml
start_date: "2026-12-20"   # null for all time
end_date: "2026-12-26"
species_count: 21
detections: 1542
species:
  - common_name: American Crow
    scientific_name: Corvus brachyrhynchos
    species_code: amecro
    count: 552
    avg_confidence: 0.78
    max_confidence: 1.0
    first_heard: "2026-12-20T06:44:15-08:00"
    last_heard: "2026-12-26T09:42:58-08:00"
```

`species_count` and `detections` describe the whole period, before `limit`.

## 13. Repairs

`repairs.async_update_issues(hass, entry)` creates or deletes issues from
the entry's current state. It is called at the end of setup and whenever the
access state or server version changes. Issue ids end in the entry id; all
issues are deleted when the entry is removed.

| Issue id | Severity | Created when | Cleared when | Placeholders |
|---|---|---|---|---|
| `guest_mode_<entry_id>` | warning | `access.mode` is `guest` | the mode is `open` or `password` | `title` |
| `unsupported_version_<entry_id>` | warning | `health.version` is an 8-digit build date older than `MIN_SUPPORTED_BUILD` | the version is supported, or is not a build date | `title`, `version`, `min_version` |
| `auth_unsupported_<entry_id>` | error | setup or reconnect raised `BirdNetGoAuthUnsupportedError` | the entry sets up | `title` |

- None is fixable in place (`is_fixable=False`) and none is persistent. The
  text of `guest_mode` tells the user to open the integration, choose
  Reconfigure and enter the BirdNET-Go password; users who chose guest access
  on purpose can ignore the issue.
- A wrong or changed password is not a repair issue: it raises
  `ConfigEntryAuthFailed` and Home Assistant shows its own reauthentication
  prompt.
- `auth_unsupported` is created in `async_setup_entry`'s error path before
  `ConfigEntryAuthFailed` is raised, because no runtime exists then.
- Versions that are not build dates (release tags, development builds)
  cannot be compared and never raise `unsupported_version`.

## 14. Diagnostics

`diagnostics.async_get_config_entry_diagnostics` returns:

```text
entry            data and options, title, version, unique_id (redacted)
access           mode, security_enabled, private_mode, via_bypass
server           version, build_date, status, database_status, uptime_seconds,
                 cpu/memory/disk figures
coordinator      last_update_success, last exception type, when each tier last ran,
                 counts: species_today, species_week, species_total, detections_today,
                 detections_week, recent, pending
streams          detection and audio: connected, reconnect count, seconds since last event
sources          per source: an index, type, present, last_seen, how many aliases of
                 each kind, whether it has a detection, whether it is excluded
```

Diagnostics reads only `entry.runtime_data`, so it does not depend on the
media proxy or the frontend module.

Redaction, applied with `async_redact_data` to the keys below wherever they
appear, and by construction for the rest:

| Never included or always redacted | Why |
|---|---|
| `password`, `token` (v1 leftovers), cookies, CSRF tokens | credentials |
| `url`, `host`, `unique_id`, entry `title`, `configuration_url`, `base_path` | locate the server |
| source `name`, `key`, registry ids, URLs, analytics ids | names of places in and around a home, and stream addresses that may embed credentials |
| `latitude`, `longitude` | never parsed ([§4](#4-data-model)) |
| sun times | they locate the station |
| detections, species names, clip names | not needed to debug; avoids a station fingerprint |
| Sentry DSN and system id, machine hostname | never parsed |

Sources appear as `source_1`, `source_2`, in key order. A snapshot test
(B7) runs diagnostics against the mock and asserts that none of the mock's
host, password, source names, registry ids or stream URLs occurs anywhere in
the output.

## 15. Frontend architecture

### 15.1 Stack and layout

TypeScript (strict), Lit 3, Vite in library mode, ESLint (flat config),
vitest. `lit` is the only runtime dependency. The bundle makes no request to
any host other than Home Assistant: no web fonts, no CDN, no analytics.

```text
frontend/
├── package.json, tsconfig.json, vite.config.ts, eslint.config.js, vitest.config.ts
├── index.html                      demo page, runs without Home Assistant
└── src/
    ├── index.ts                    registers every element; imports all cards
    ├── types/
    │   ├── contract.ts             the contract (§10, §11, §16)
    │   └── ha.ts                   the parts of HomeAssistant the cards use
    ├── data/
    │   ├── store.ts                subscription store (§15.2)
    │   ├── commands.ts             typed wrappers for one-shot commands
    │   └── media.ts                signed media helper (§15.3)
    ├── util/                       format.ts (numbers, percentages), time.ts (relative and absolute)
    ├── localize/
    │   ├── localize.ts
    │   └── languages/en/           common.json plus one file per card
    ├── styles/                     tokens.ts (§17.2), shared.ts
    ├── components/                 shared visual components (§17.5)
    ├── cards/
    │   ├── base-card.ts            state handling shared by every card (§15.5)
    │   ├── base-editor.ts
    │   ├── detection/  species/  sources/  activity/  stats/  server/
    │   │   └── index.ts, <name>-card.ts, <name>-editor.ts
    ├── strategy/                   dashboard and view strategy (§16.7)
    └── demo/                       mocked hass and fixture data for index.html and tests
```

Build output is one ES module,
`custom_components/birdnet_go/www/birdnet-go-cards.js`, target ES2022, no
code splitting. It is git-ignored; release zips contain it.

F1 creates every `cards/<name>/index.ts` and `strategy/index.ts` as a
placeholder that registers its element, and `src/index.ts` importing all of
them. Later issues replace only the files in their own folder, so parallel
card work never edits a shared file.

### 15.2 Data store

`data/store.ts` gives every card on a page the same state for a server.

```ts
type StoreStatus = "connecting" | "ready" | "reconnecting" | "error";

interface StoreState {
  status: StoreStatus;
  snapshot: Snapshot | null;        // last known, kept while reconnecting
  error: WsError | null;            // set when status is "error"
  levels: Record<SourceKey, AudioLevel>;
  pending: PendingDetection[];
}

interface StoreOptions { levels?: boolean; pending?: boolean }

function getStore(hass: HomeAssistant, entryId?: EntryId): EntryStore;

interface EntryStore {
  readonly state: StoreState;
  subscribe(listener: (state: StoreState) => void, options?: StoreOptions): () => void;
}
```

- One store per `(hass.connection, entry_id ?? "")`. It opens
  `birdnet_go/subscribe` when the first listener arrives and closes it 5 s
  after the last one leaves.
- The subscription's `levels` and `pending` flags are the union of what the
  listeners asked for. When the union changes, the store re-subscribes.
- `snapshot` replaces the state. `update` does
  `snapshot = { ...snapshot, ...changes }`. State objects are treated as
  immutable, so Lit's change detection works by identity.
- A `closed` event with reason `unloaded`, or a `not_loaded` error, puts the
  store in `reconnecting` and retries after 1, 2, 5, 10, then every 30 s.
  `not_found` and `entry_required` are terminal (`error`).
- Home Assistant's own reconnect re-sends the subscribe message; the new
  `snapshot` replaces the state.

One-shot commands (`data/commands.ts`) are thin typed wrappers:

```ts
function callCommand<T extends WsCommandType>(
  hass: HomeAssistant, request: WsRequest<T>
): Promise<WsResponse<T>>;
```

### 15.3 Media helper

`data/media.ts` turns `MediaPath`s into loadable URLs.

- `signedUrl(hass, path): Promise<string>` collects the paths requested in
  the same animation frame and signs them with one `birdnet_go/media/sign`.
- Results are cached per path until 5 minutes before `expires_at`.
- An `<img>` or `<audio>` error event carries no status code. When an
  element fails to load a signed URL, the helper requests the same URL once
  with `fetch` and `Range: bytes=0-0` to read the status:
  - `401`: the signature is no longer valid (Home Assistant restarted, the
    URL expired). Drop the cache entry, sign again, retry once.
  - `503`: BirdNET-Go is still writing the clip or spectrogram. Retry after
    `Retry-After` (at least 2 s), up to 5 times; the component shows the
    "still saving" state meanwhile ([§18.1](#181-detection-card)).
  - `404`: the media does not exist; the component shows its "missing"
    state.
  - anything else: one retry after 5 s, then the error state.
- Components use it through a Lit directive, `signedSrc(path)`, so a
  template never sees an unsigned path.

### 15.4 Serving and registering the bundle

`frontend.py`:

- Serves `custom_components/birdnet_go/www/` at `/birdnet_go/static` with
  `hass.http.async_register_static_paths([StaticPathConfig(...)])`, once.
- The module URL is `/birdnet_go/static/birdnet-go-cards.js?v=<hash>`, where
  `<hash>` is the first 8 hex digits of the file's SHA-256, computed in the
  executor. A new build therefore always gets a new URL.
- `async_register(hass, entry)`: if the entry's `register_cards` option is
  on, add the entry id to a set in `hass.data`; when the set goes from empty
  to non-empty call `frontend.add_extra_js_url(hass, url)`.
  `async_unregister` removes the id and calls `remove_extra_js_url` when the
  set is empty again.
- If the `frontend` integration is not loaded, do nothing.
- If the bundle file is missing, log **one** warning per Home Assistant run
  that names the expected path and says the cards are unavailable; setup
  continues and every other feature works.

Open browser tabs load the bundle at their next reload.

Every element is defined behind `if (!customElements.get(name))`, so a
bundle that a user also added by hand as a dashboard resource does not
throw.

### 15.5 Cards, editors and registration

| Element | `type:` | Editor element |
|---|---|---|
| `birdnet-go-detection-card` | `custom:birdnet-go-detection-card` | `birdnet-go-detection-card-editor` |
| `birdnet-go-species-card` | `custom:birdnet-go-species-card` | `birdnet-go-species-card-editor` |
| `birdnet-go-sources-card` | `custom:birdnet-go-sources-card` | `birdnet-go-sources-card-editor` |
| `birdnet-go-activity-card` | `custom:birdnet-go-activity-card` | `birdnet-go-activity-card-editor` |
| `birdnet-go-stats-card` | `custom:birdnet-go-stats-card` | `birdnet-go-stats-card-editor` |
| `birdnet-go-server-card` | `custom:birdnet-go-server-card` | `birdnet-go-server-card-editor` |
| `ll-strategy-dashboard-birdnet-go` | `strategy: {type: custom:birdnet-go}` on a dashboard | – |
| `ll-strategy-view-birdnet-go` | `strategy: {type: custom:birdnet-go}` on a view | – |

Each card pushes `{type, name, description, preview: true, documentationURL}`
onto `window.customCards` and implements `setConfig`, `getCardSize`,
`getGridOptions`, `static getConfigElement` and `static getStubConfig`.

`cards/base-card.ts` (`BirdnetGoBaseCard`) owns what every card shares:

- `setConfig` validation hook, `hass` property, store subscription and
  teardown;
- the state machine of [§17.6](#176-states), so each card writes only its
  `renderContent(snapshot)` and its skeleton and empty templates;
- the `ha-card` wrapper, the heading, and the container that container
  queries measure.

Editors extend `base-editor.ts`, render one `ha-form` from a schema of Home
Assistant selectors, and fire `config-changed`. The entry field is a select
filled from `birdnet_go/entries`, shown only when more than one entry
exists. Every option in [§16](#16-card-configuration-and-dashboard-strategy)
is editable in the visual editor.

Opening an entity's more-info dialog from a card: find the entity in
`hass.entities` whose `platform` is `birdnet_go`, whose `device_id` is the
hub's or source's `device_id`, and whose `translation_key` is the entity key
of [§9](#9-entities-and-events); fire `hass-more-info`. If no entity matches
(disabled, removed), the element is not interactive.

### 15.6 Localisation and formatting

- Strings live in `localize/languages/en/*.json` and are looked up with
  `localize(hass, "card.species.title")`. The language follows
  `hass.locale.language`, falling back to English.
- Numbers, dates and times use `hass.locale` (number format, 12/24-hour
  clock, time zone setting). Relative times ("2 minutes ago") use
  `Intl.RelativeTimeFormat` and refresh every 30 s.
- Copy is sentence case. Scientific names are never translated and are set
  in italics.

### 15.7 Demo page and tests

`index.html` mounts every card against `demo/`'s mocked `hass`, which
answers the commands and emits subscription events from fixture data shaped
by `contract.ts`. It offers a theme switch (light, dark), a width control
and a state switch (ready, loading, empty, offline, error, guest), which is
also what the screenshot pipeline (F8) drives. Fixture data uses the species
of `tests/fixtures/v2`, sources named Deck, Front Yard and Guest Gate, and no
real host, coordinate or person.

## 16. Card configuration and dashboard strategy

Types: `contract.ts`. Every card accepts:

| Option | Type | Default | |
|---|---|---|---|
| `type` | string | – | required |
| `entry_id` | string | the only entry | Which server |
| `title` | string | localised per card | `""` hides the heading |

`setConfig` throws a readable error for an unknown option value (wrong
type, number out of range). Unknown keys are ignored, so configs survive
downgrades.

### 16.1 Detection card

| Option | Type | Default | |
|---|---|---|---|
| `source` | source key | all sources | Show only this source's detections |
| `show_spectrogram` | boolean | `true` | |
| `show_audio` | boolean | `true` | Playback control |
| `recent_count` | 0–12 | `4` | Earlier detections under the hero |

### 16.2 Species card

| Option | Type | Default | |
|---|---|---|---|
| `period` | `today`, `week`, `all` | `today` | Period shown first |
| `show_period_toggle` | boolean | `true` | |
| `sort` | `count`, `recent`, `name`, `confidence` | `count` | |
| `rows` | 0–50 | `8` | Rows before "Show all"; `0` shows all |
| `show_heat_strip` | boolean | `true` | Hour-of-day strip (day periods) |
| `show_images` | boolean | `true` | |

### 16.3 Sources card

| Option | Type | Default | |
|---|---|---|---|
| `sources` | list of source keys | all, by name | Which sources, in this order |
| `compact` | boolean | `false` | One line per source |
| `show_levels` | boolean | `true` | Live level meters |
| `show_pending` | boolean | `true` | "Hearing now" line |

### 16.4 Activity card

| Option | Type | Default | |
|---|---|---|---|
| `view` | `day`, `week` | `day` | View shown first |
| `show_view_toggle` | boolean | `true` | |
| `rows` | 0–20 | `6` | Species rows in the day heatmap; `0` is totals only |
| `days` | `7`, `14`, `30` | `7` | Days in the week view |
| `show_sun` | boolean | `true` | Sunrise and sunset markers |

### 16.5 Stats card

| Option | Type | Default | |
|---|---|---|---|
| `stats` | list of `detections_today`, `species_today`, `new_species_today`, `detections_week`, `species_week`, `species_total` | `[detections_today, species_today, new_species_today, species_total]` | Tiles, in order |
| `show_trend` | boolean | `true` | 7-day sparkline on `detections_today` |

### 16.6 Server card

| Option | Type | Default | |
|---|---|---|---|
| `show_resources` | boolean | `true` | CPU, memory and disk meters |
| `show_details` | boolean | `true` | Version, database and access lines |

### 16.7 Strategy

```yaml
# A whole dashboard
strategy:
  type: custom:birdnet-go
```

```yaml
# One view inside an existing dashboard
views:
  - strategy:
      type: custom:birdnet-go
      entry_id: 01JF0000000000000000000000
      hide: [server]
      cards:
        species: {rows: 12}
```

| Option | Type | Default | |
|---|---|---|---|
| `entry_id` | string | all entries (dashboard), the only entry (view) | |
| `title` | string | entry title | View title |
| `icon` | string | `mdi:bird` | View icon |
| `hide` | list of `detection`, `stats`, `species`, `activity`, `sources`, `server` | `[]` | Cards to leave out |
| `cards` | map of card key → options | `{}` | Merged over each card's defaults |

The **dashboard strategy** calls `birdnet_go/entries` and returns one view
per entry (or the one named by `entry_id`), each `{strategy: {type:
"custom:birdnet-go", entry_id, ...}, title, icon, path}`. With no entry it
returns a single view holding a markdown card that says how to add the
integration. With several entries and no `entry_id`, a **view strategy**
returns the same explanatory card, naming the entries to choose from.

The **view strategy** returns a sections view (`type: sections`,
`max_columns: 3`):

| Section | Heading | Cards (grid columns of 12) |
|---|---|---|
| 1 | Now | detection (12), stats (12) |
| 2 | Today | species (12), activity (12) |
| 3 | Station | sources (12), server (12) |

Headings are `heading` cards with localised text. A hidden card is omitted;
a section with no cards is omitted. The sources card is omitted in guest
mode. `examples/dashboard.yaml` (F7) writes the same layout out by hand for
users who want to rearrange it.

## 17. Design system

### 17.1 Direction

The cards sit inside other people's dashboards and themes, so they take
their colours, font and corner radius from Home Assistant and spend their
character on three things from the subject itself:

1. **The spectrogram is the player.** In the detection card the sonogram of
   the call is a full-width band that plays when pressed, with a playhead
   crossing it. It is the one loud element; everything around it is quiet.
2. **The day ribbon.** Birdsong is a time-of-day phenomenon. A 24-hour strip
   with dawn and dusk marked appears wherever a species or a day is
   summarised: on leaderboard rows, in the activity card, in the species
   dialog. It is always read the same way: midnight at the left, more
   detections is more ink.
3. **Field-guide naming.** Every species is a common name with its
   scientific name in italics beneath, the way a field guide prints it.
   Photos are rounded rectangles like guide plates, never circles.

What the cards deliberately do not do: no gradients, no drop shadows beyond
`ha-card`'s own, no boxes inside the card (regions are separated by space
and hairlines), no capitalised labels, no colour used as decoration, no
categorical colour palette at all.

### 17.2 Tokens

Defined once in `styles/tokens.ts` on `:host`, derived from Home Assistant
theme variables so they follow any theme:

```css
:host {
  --bn-surface: var(--ha-card-background, var(--card-background-color, #fff));
  --bn-text: var(--primary-text-color);
  --bn-text-2: var(--secondary-text-color);
  --bn-rule: var(--divider-color);
  --bn-accent: color-mix(in oklab, var(--primary-color) 60%, var(--primary-text-color));
  --bn-accent-wash: color-mix(in oklab, var(--bn-accent) 14%, var(--bn-surface));
  --bn-track: color-mix(in oklab, var(--primary-text-color) 8%, var(--bn-surface));

  /* Sequential scale for heat cells: more detections, more accent. */
  --bn-heat-0: var(--bn-track);
  --bn-heat-1: color-mix(in oklab, var(--bn-accent) 52%, var(--bn-surface));
  --bn-heat-2: color-mix(in oklab, var(--bn-accent) 68%, var(--bn-surface));
  --bn-heat-3: color-mix(in oklab, var(--bn-accent) 84%, var(--bn-surface));
  --bn-heat-4: var(--bn-accent);

  --bn-good: var(--success-color);
  --bn-warn: var(--warning-color);
  --bn-bad: var(--error-color);

  --bn-radius: var(--ha-card-border-radius, 12px);
  --bn-radius-image: 8px;
  --bn-gap: 16px;          /* card padding and the gap between regions */
  --bn-gap-s: 8px;
}
```

`--bn-accent` mixes the theme's primary colour toward the text colour. That
moves it away from the card surface in light and dark themes alike, which
the raw primary colour does not guarantee (Home Assistant's default blue is
2.6:1 on white). Mixed in OKLab and measured as WCAG contrast against the
card surface, for six theme combinations:

| Theme (primary on surface) | `--bn-accent` | Contrast vs surface | Heat steps 1–4 vs surface |
|---|---|---|---|
| default light (`#03a9f4` on `#ffffff`) | `#2b6f99` | 5.47 | 2.21, 2.93, 3.99, 5.47 |
| default dark (`#03a9f4` on `#1c1c1c`) | `#7ec1ee` | 8.72 | 3.07, 4.44, 6.34, 8.72 |
| light, `#009ac7` on `#ffffff` | `#216079` | 6.97 | 2.45, 3.39, 4.83, 6.97 |
| dark, `#009ac7` on `#1c1c1c` | `#79b7d3` | 7.73 | 2.83, 4.05, 5.68, 7.73 |
| light, orange `#ff9800` on `#fafafa` | `#9f662a` | 4.56 | 2.04, 2.64, 3.44, 4.56 |
| dark, violet `#bb86fc` on `#121212` | `#d5b8ff` | 10.82 | 3.35, 5.08, 7.55, 10.82 |

In all six the scale is one hue, monotone in lightness, with adjacent steps
at least 0.06 apart in OKLCH lightness and the lightest step at or above
2:1. The scale recedes toward the surface in both modes, so "more ink is
more birds" holds in light and dark without a separate dark palette. F5
re-runs the validation as a unit test on the default light and dark themes.

Browsers without `color-mix()` get `--bn-accent: var(--primary-color)` and
heat steps as that colour at 30%, 50%, 75% and 100% opacity, through
`@supports not (color: color-mix(in oklab, red, blue))`.

### 17.3 Type

The font is inherited from Home Assistant; nothing is loaded.

| Role | Size / line height | Weight | Used for |
|---|---|---|---|
| Hero name | 22 / 28 px (20 / 26 narrow) | 500 | Species name in the detection card and dialog |
| Figure | 28 / 32 px | 500 | Stat tile values |
| Primary | 16 / 22 px | 400 | Species and source names in lists |
| Body | 14 / 20 px | 400 | Everything else |
| Caption | 12 / 16 px | 400 | Scientific names in lists, axis labels, credits |

- Scientific names: italic, `--bn-text-2`.
- Numbers that line up in a column (counts in the leaderboard, meter
  figures, axis ticks) use `font-variant-numeric: tabular-nums`. Stat tile
  figures use proportional figures.
- Text is never coloured with the accent or a status colour. Colour sits in
  the mark or icon beside it.
- Lines of prose (empty and error messages) are at most 60 characters wide
  and left-aligned.

### 17.4 Layout rules

These hold for every card:

1. **Container queries, not media queries.** The card root is
   `container-type: inline-size`. Width classes: **narrow** below 340 px,
   **medium** 340–559 px, **wide** 560 px and up. Cards must render
   correctly from 240 px.
2. **Primary text is never truncated.** Species names, source names and
   stat values wrap (`overflow-wrap: anywhere`); they never get an ellipsis
   and are never clipped. When space runs out, secondary elements move to
   another line or are dropped in the order each card's spec gives.
3. **No horizontal scrolling**, at any width, in the card or inside it.
   Nothing has a fixed width larger than 240 px. Grids use `minmax(0, 1fr)`.
4. **No inner vertical scrolling.** Cards grow; long lists use "Show all".
5. **Theme variables only.** No hex colour appears in component CSS except
   as a `var()` fallback.
6. **One accent.** Data marks use `--bn-accent` and the heat scale. Status
   colours mean status and always come with an icon and a word.
7. **Touch and keyboard.** Interactive targets are at least 44 × 44 px.
   Everything that reacts to a pointer is reachable and operable by
   keyboard, with a visible focus ring
   (`outline: 2px solid var(--bn-accent); outline-offset: 2px`).
8. **Motion** is limited to: the hero cross-fade when a new detection
   arrives (200 ms), the playhead, the level meters, and dialog and expand
   transitions. All of it is off under `prefers-reduced-motion: reduce`.
9. **Sections layout.** `getGridOptions()` returns `columns: 12`,
   `min_columns: 6` and `rows: "auto"` for every card except stats
   (`min_columns: 4`).

Chart rules:

- A single number is a stat tile, not a chart. A ratio against a limit is a
  meter. Ranked quantities are horizontal bars on one baseline. A grid of
  magnitudes is a heatmap in one hue.
- Bars are at most 24 px thick, rounded 4 px at the data end and square at
  the baseline. Lines are 2 px. Touching marks are separated by a 2 px gap
  of surface colour, never by a border.
- Gridlines and axes are solid 1 px `--bn-rule`. No dashed grid, no second
  axis.
- Label selectively: the extreme and the current value, not every mark.
  Every other value is reachable by hover and keyboard focus (a tooltip) and
  through a visually hidden table for screen readers. A tooltip is never the
  only way to read a value that matters.
- Hover targets are at least 24 px in each direction, larger than the mark.
- While data refreshes, the previous render stays in place. No spinner or
  skeleton replaces content that was already shown.

### 17.5 Shared components

Built by F2 in `components/`, used by every card:

| Element | Purpose |
|---|---|
| `bn-species-image` | Signed species photo with a neutral bird-glyph placeholder while loading, on error and when images are off. Square, `--bn-radius-image`. |
| `bn-species-name` | Common name over italic scientific name; sizes `hero`, `row`. |
| `bn-day-ribbon` | 24 heat cells from `hourly_counts`, optional sun markers, optional hour labels; focusable cells with tooltips. |
| `bn-meter` | A track and fill for a 0–100 value with optional thresholds and a label slot. |
| `bn-badge` | Icon plus word on `--bn-accent-wash`; used for "New". |
| `bn-status` | Status dot or icon plus word, in `good`, `warn`, `bad` or `neutral`. |
| `bn-spectrogram-player` | Spectrogram band with play/pause, playhead, seek and the pending and error states. |
| `bn-state` | The loading, empty, error and notice templates of §17.6. |
| `bn-tooltip` | One tooltip implementation for hover and focus. |
| `bn-segmented` | The two- or three-way toggle used for period and view. |

Only one clip plays at a time across all cards: `bn-spectrogram-player`
instances coordinate through a module-level controller.

### 17.6 States

`base-card.ts` picks one of these from the store state. Each card supplies
its own skeleton and empty content; the rest is shared.

| State | When | What the card shows |
|---|---|---|
| **Loading** | `status` is `connecting` and there is no snapshot | A skeleton with the same blocks and heights as the loaded layout, in `--bn-track`, `aria-busy="true"`. No spinner. |
| **Ready** | a snapshot exists and `server.online` | Content |
| **Empty** | ready, but the card's data is empty | The card's frame (heading, axes, toggles) stays; the data area holds one line saying what is missing and what will fill it. Copy per card in §18. |
| **Offline** | a snapshot exists and `server.online` is false | The last content at 60% opacity under a notice line: warning icon, "BirdNET-Go is offline", and "Last update 12 minutes ago". Controls that need the server are disabled. |
| **Reconnecting** | `status` is `reconnecting` | As offline, with "Reconnecting to the integration" |
| **Error** | `status` is `error` | An icon, a one-sentence cause and one action, by error code (below). No stale content. |
| **Guest** | `entry.access_mode` is `guest` | Content, without source labels. Only the sources and server cards change visibly (§18.3, §18.6). |

Error copy:

| Code | Message | Action |
|---|---|---|
| `not_found` | "This card points at a BirdNET-Go server that is no longer set up." | "Edit card" (opens the card editor when in edit mode) |
| `entry_required` | "More than one BirdNET-Go server is set up. Choose one for this card." | "Edit card" |
| `not_loaded` after 60 s of retries | "The BirdNET-Go integration is not running." | "Open integration" (link to `/config/integrations/integration/birdnet_go`, admins only) |
| command unknown (integration missing or older than the cards) | "The BirdNET-Go integration is not installed or needs an update." | "Open integration" |
| anything else | "Something went wrong loading BirdNET-Go data." | "Try again" |

Messages state the cause and the fix, do not apologise and do not show raw
error text; the raw message goes to the browser console.

## 18. Visual specification per card

For each card: the layout at each width class, where every element's data
comes from, interactions, and states. `S` is the store's snapshot. Wireframes
are schematic; spacing follows [§17](#17-design-system).

### 18.1 Detection card

The newest detection, large, with its recording. Default title: none (the
species name is the heading).

Wide (≥ 560 px):

```text
┌──────────────────────────────────────────────────────────────┐
│ ┌────────────┐  American Crow                      [★ New]   │
│ │            │  Corvus brachyrhynchos                        │
│ │   photo    │                                               │
│ │  144×144   │  95% confidence   Front Yard   2 minutes ago  │
│ └────────────┘  Photo: Adam Jackson, CC0 1.0                 │
├──────────────────────────────────────────────────────────────┤
│ ▶ ░▒▓█▓▒░░▒▓██▓▒░░░▒▓█▓░░▒▒▓▓█▓▒░░│░░▒▓█▓▒░░    0:04 / 0:31  │  spectrogram band
├──────────────────────────────────────────────────────────────┤
│ ▢ House Finch          Deck          9:35 AM            99%  │
│ ▢ Black Phoebe         Guest Gate    8:26 AM            87%  │
└──────────────────────────────────────────────────────────────┘
```

Medium (340–559 px): the photo is 96 px beside the names; the confidence,
source and time line wraps under the names; the credit moves under the
spectrogram; recent rows drop the source column to a second line.

Narrow (< 340 px):

```text
┌──────────────────────────┐
│ ┌──────────────────────┐ │
│ │     photo 16:9       │ │
│ └──────────────────────┘ │
│ American Crow    [★ New] │
│ Corvus brachyrhynchos    │
│ 95% confidence           │
│ Front Yard               │
│ 2 minutes ago            │
│ ▶ ░▒▓█▓▒░░▒▓█│▓▒░░▒▓█▓░  │
│ ▢ House Finch        99% │
│   Deck, 9:35 AM          │
└──────────────────────────┘
```

| Element | Data | Notes |
|---|---|---|
| Photo | `species.image` of the shown detection | `bn-species-image`; pressing it opens the species dialog (§18.2) |
| Common and scientific name | `species.common_name`, `species.scientific_name` | Hero size; wraps |
| "New" badge | `is_new_species` | Star icon and the word "New"; absent otherwise |
| Confidence | `confidence` | "95% confidence", one figure; no meter, no colour coding |
| Source | `source.name` | With a microphone icon; omitted when `source` is `null` |
| Time | `detected_at` | Relative, refreshed every 30 s; absolute time in the tooltip and `title` |
| Photo credit | `species.image_credit` | "Photo: {author}, {license}", caption size, license linked to `license_url`; omitted when `null` |
| Spectrogram band | `media.spectrogram` | Full card width, edge to edge, height `clamp(72px, 22cqw, 140px)`, `object-fit: fill`; hidden when `show_spectrogram` is false or the path is `null` |
| Playback | `media.audio` | Play/pause button (44 px) at the band's left, a 2 px playhead, elapsed and total time; hidden when `show_audio` is false or the path is `null` |
| Recent list | `S.recent` without the shown detection, filtered by `source`, first `recent_count` | Thumbnail 32 px, common name (wraps), source, clock time, confidence |

The shown detection is `S.latest`, or with a `source` filter the first item
of `S.recent` from that source (falling back to that source's
`S.sources[].last_detection`).

Interactions:

- Pressing the band or the button plays the clip; pressing the band while
  playing seeks to that point. Space and Enter toggle; Left and Right seek
  1 s; the band is one tab stop with `role="slider"` reporting the time.
- With `show_audio` false the band is a plain image.
- Pressing a recent row **pins** that detection as the hero. A "Back to
  latest" button appears beside the badge position. While pinned, new
  detections update the recent list but not the hero. The pin clears on the
  button, or after 2 minutes without interaction.
- When not pinned, a new detection cross-fades the hero and stops any
  playing clip only if it finished or was never started.

States:

| State | Content |
|---|---|
| Loading | Skeleton: photo block, two text lines, the band, `recent_count` rows |
| Empty (`S.latest` is `null`, or the source has none) | Bird glyph, "No detections yet", "BirdNET-Go is listening. The first bird it hears appears here." |
| Recording not ready (`503`) | The band shows a neutral track with "Recording is still being saved"; it loads by itself when ready |
| Recording missing (`404`, or no clip) | The band is omitted |
| Photo missing | The bird-glyph placeholder |
| Offline, Error, Guest | §17.6. In guest mode source labels are absent and the `source` option is ignored with an editor hint. |

### 18.2 Species card and species dialog

A ranked list of species for a period. Default title: "Species".

Wide:

```text
┌──────────────────────────────────────────────────────────────────┐
│ Species                            [ Today | Week | All time ] ⇅ │
├──────────────────────────────────────────────────────────────────┤
│ ▢ American Crow        ▁▁▁▁▁▁▅█▂▄▁▁▁▁▁▁▁▁▁▁▁▁▁▁  ━━━━━━━━━━━  48 │
│   Corvus brachyrhynchos                                          │
│ ▢ House Finch  [★ New] ▁▁▁▁▁▁▁▂█▆▁▁▁▁▁▁▁▁▁▁▁▁▁▁  ━━━━━━━      30 │
│   Haemorhous mexicanus                                           │
│                    Show all 21 species                           │
└──────────────────────────────────────────────────────────────────┘
```

Row columns, wide, in order: photo (40 px), names (`minmax(0, 1fr)`), day
ribbon (168 px), bar (`minmax(80px, 1fr)`), count (tabular, right-aligned).

Medium: photo (40 px), names with the day ribbon on a line beneath them,
count. The bar becomes a 4 px line under the row's text block.

Narrow (must hold 21 rows at 300 px with no collision):

```text
┌──────────────────────────┐
│ Species               ⇅  │
│ [ Today | Week | All ]   │
│ ▢ American Crow       48 │
│   Corvus brachyrhynchos  │
│   ▁▁▁▁▁▁▅█▂▄▁▁▁▁▁▁▁▁▁▁▁▁ │
│ ▢ House Finch         30 │
│   [★ New]                │
│   Haemorhous mexicanus   │
│   ▁▁▁▁▁▁▁▂█▆▁▁▁▁▁▁▁▁▁▁▁▁ │
└──────────────────────────┘
```

Photo 32 px; the name wraps beside a count column sized to the widest
count; the badge, scientific name and ribbon each take their own line under
the name; there is no bar. Below 280 px the scientific name is dropped.

| Element | Data | Notes |
|---|---|---|
| Period toggle | config `period`, then viewer's choice | `bn-segmented`; hidden when `show_period_toggle` is false. Labels: "Today", "Week", "All time" ("All" at narrow) |
| Rows, `today` | `S.species_today` | Live |
| Rows, `week` and `all` | `birdnet_go/species` | Fetched when chosen; re-fetched when `S.summary.detections_week` (week) or `S.summary.species_total` (all) changes, at most once a minute |
| Photo | `species.image` | Hidden when `show_images` is false |
| Names | `species.common_name`, `species.scientific_name` | |
| "New" badge | `is_new` | |
| Day ribbon | `hourly_counts` | `bn-day-ribbon`, 24 cells, 12 px tall, quantised on the row's own maximum; only for day periods and when `show_heat_strip` |
| Last heard (week, all) | `last_heard` | Takes the ribbon's place: "Yesterday", "3 days ago" |
| Bar | `count` / largest `count` in the list | 8 px thick, `--bn-accent` on no track, rounded data end |
| Count | `count` | Locale-formatted integer |
| Sort button | config `sort`, then viewer's choice | Icon button with a menu: "Most detections", "Most recent", "Name", "Highest confidence" |
| "Show all" | list length and `rows` | Text button "Show all 21 species" / "Show fewer"; absent when the list fits or `rows` is 0 |

Sorting is done in the card: `count` by `count` descending, `recent` by
`last_heard` descending, `name` by common name in the locale's collation,
`confidence` by `max_confidence` descending. Ties fall back to common name.
The bar always encodes `count`, whatever the sort.

Rows are buttons: pressing one (or Enter) opens the species dialog.

States:

| State | Content |
|---|---|
| Loading | Heading, toggle, and `rows` skeleton rows |
| Loading another period | The previous list at 60% opacity until the new one arrives |
| Empty, today | "No birds heard yet today" and, if the week has data, a text button "Show this week" |
| Empty, week or all | "No detections in this period" |
| Command failed | The period toggle stays; the list area shows "Could not load this period" with "Try again" |
| Offline, Error, Guest | §17.6 |

**Species dialog** (F3; opened from this card, the detection card and the
activity card). An `ha-dialog`, full-screen below 450 px.

```text
┌───────────────────────────────────────────────┐
│ American Crow                              ✕  │
│ Corvus brachyrhynchos                         │
│ ┌───────────────────────────────────────────┐ │
│ │               photo 16:9                  │ │
│ └───────────────────────────────────────────┘ │
│ Photo: Adam Jackson, CC0 1.0                  │
│                                               │
│ 48 today    552 this week    20,478 all time  │
│ First heard 16 July 2026                      │
│                                               │
│ Today by hour                                 │
│ ▁▁▁▁▁▁▅█▂▄▁▁▁▁▁▁▁▁▁▁▁▁▁▁                      │
│ 12 AM      6 AM      12 PM      6 PM          │
│                                               │
│ Last 30 days                                  │
│ ▂▃▅▂▁▃▆█▅▃▂▂▄▅▃▂▁▂▃▅▆▄▃▂▃▄▅▃▂▄                │
│                                               │
│ Recent recordings                             │
│ ▶ 9:42 AM today    Front Yard          95%    │
│ ▶ 9:31 AM today    Deck                88%    │
│               Show more                       │
│                                               │
│ eBird                                         │
└───────────────────────────────────────────────┘
```

| Element | Data |
|---|---|
| Counts | today: the row in `S.species_today`; week and all time: `birdnet_go/species` rows for this species |
| First heard | `first_seen` |
| Today by hour | `hourly_counts` from `S.species_today`, with hour labels and sun markers from `S.activity.sun` |
| Last 30 days | `birdnet_go/activity/range` with `days: 30` and `species`; columns, one per day, tooltip per column |
| Recent recordings | `birdnet_go/detections` with `species`, `limit: 5`; "Show more" adds 5 |
| Recording row | time, `source.name`, confidence; pressing it expands a `bn-spectrogram-player` under the row |
| eBird link | `https://ebird.org/species/{species_code}`, new tab, `rel="noopener noreferrer"`; omitted when the code is `null` |

Each part loads independently and shows its own one-line failure without
blanking the dialog.

### 18.3 Sources card

One tile per microphone: what it last heard, how busy it is, and its live
level. Default title: "Sources".

A tile:

```text
┌──────────────────────────────┐
│ Front Yard                   │
│ ● Heard 2 minutes ago        │
│                              │
│ ▢ American Crow              │
│   Corvus brachyrhynchos  95% │
│                              │
│ Hearing now: House Finch     │
│ ▮▮▮▮▮▮▮▯▯▯▯▯▯▯▯▯▯▯▯▯   34    │
│ 61 detections today          │
└──────────────────────────────┘
```

Tiles sit in `grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr))`:
one column when narrow, two from about 460 px, three from about 700 px. One
to six sources fill the grid without orphaned gaps because the columns
stretch; tiles in a row share a height. Tiles are separated by `--bn-gap`
and a hairline, not by boxes.

| Element | Data | Notes |
|---|---|---|
| Name | `sources[].name` | Primary size; wraps |
| Status | `active`, `last_detection.detected_at`, `present` | `bn-status`: `good` "Heard 2 minutes ago" when `active`; `neutral` "Quiet for 3 hours" otherwise; `neutral` "No detections yet" when there is none; `warn` "Not reported by BirdNET-Go" when `present` is false |
| Last species | `last_detection.species` | Thumbnail 32 px, common name (wraps, never truncated), scientific name, confidence |
| Hearing now | `store.pending` filtered to this source and `status != "rejected"` | "Hearing now: {common names}"; the line is absent when nothing is pending or `show_pending` is false |
| Level meter | `store.levels[key]`, falling back to `sources[].level` | `bn-meter`, 6 px, fill `--bn-accent`, figure at the right; width changes ease over 200 ms. Hidden when `show_levels` is false or `S.server.audio_stream_connected` is `null` |
| Clipping | `levels[key].clipping` or `sources[].clipping` | The fill turns `--bn-bad` and a warning icon with "Clipping" replaces the figure |
| Detections today | `sources[].detections_today` | "61 detections today"; omitted when `null` |

The card subscribes with `levels: show_levels` and `pending: show_pending`.

**Compact** (`compact: true`): one row per source.

```text
Front Yard    ▢ American Crow     2 min ago   ▮▮▮▮▯▯▯▯
Deck          ▢ House Finch       9 min ago   ▮▮▯▯▯▯▯▯
```

Columns, in order: name, last species, relative time, mini meter (64 px). At
medium width the meter drops under the time. At narrow width each source
takes two lines: name and time, then species; the meter becomes a 2 px line
under the row.

Pressing a tile or row opens the more-info dialog of that source's
`last_species` sensor ([§15.5](#155-cards-editors-and-registration)).

States:

| State | Content |
|---|---|
| Loading | Two skeleton tiles |
| Empty (no sources, privileged mode) | "No audio sources found" and "Sources appear here once BirdNET-Go reports them." |
| Guest | No tiles. A notice: "Sources are hidden with guest access." and "Add the BirdNET-Go password to see each microphone." with an "Open integration" action for admins |
| Audio stream down (`audio_stream_connected` is false) | Meters show an empty track and "Level unavailable" |
| Offline, Error | §17.6 |

### 18.4 Activity card

When birds were heard: by hour for a day, by day for a week. Default title:
"Activity".

Day view, wide and medium:

```text
┌────────────────────────────────────────────────────────────────┐
│ Activity                                      [ Day | Week ]   │
│ ‹  Today, 26 December  ›                      162 detections   │
│                                                                │
│        ☀ 7:00 AM                               ☾ 6:00 PM       │
│ ░░░░░░░│                                       │░░░░░░░░░░░░░  │  night tint
│        │   ▂▆▅█                                │               │  totals, 56 px
│ ───────┴───────────────────────────────────────┴─────────────  │
│ American Crow    ▢▢▢▢▢▢▣▩▤▣▢▢▢▢▢▢▢▢▢▢▢▢▢▢                   48 │
│ House Finch      ▢▢▢▢▢▢▢▤▩▣▢▢▢▢▢▢▢▢▢▢▢▢▢▢                   30 │
│ Black Phoebe     ▢▢▢▢▢▢▣▤▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢                   17 │
│                  12 AM    6 AM     12 PM    6 PM               │
│ Fewer ▢▤▣▩■ More                                               │
└────────────────────────────────────────────────────────────────┘
```

Narrow: the species name moves to its own line above its row of cells, with
the count at the end of that line, so names are never truncated and the 24
cells get the full width. Hour labels reduce to "12 AM", "12 PM". The
"detections" total moves under the date.

| Element | Data | Notes |
|---|---|---|
| View toggle | config `view`, then viewer's choice | Hidden when `show_view_toggle` is false |
| Date stepper | starts at `S.summary.date` | Previous and next buttons; next is disabled on today. "Today", "Yesterday", then a full date |
| Total | today: `S.summary.detections_today`; other dates: `total` of `birdnet_go/activity/day` | |
| Totals strip | today: `S.activity.hourly_today`; other dates: `hourly_totals` | 24 columns, at most 24 px wide, rounded tops; the tallest column is labelled with its value |
| Sun markers | today: `S.activity.sun`; other dates: `sun` | A vertical hairline at sunrise and at sunset with an icon and the time; the hours before civil dawn and after civil dusk carry a `--bn-track` tint behind the strip. Absent when `sun` is `null` or `show_sun` is false |
| Heat rows | today: `S.species_today`; other dates: `species`; the first `rows` by count | `bn-day-ribbon` per row, cells 14 px tall with 2 px gaps |
| Row label and count | `species.common_name`, `count` | Pressing the label opens the species dialog |
| Hour axis | – | Labels at 0, 6, 12, 18 in the user's clock format |
| Legend | the scale | "Fewer", five swatches, "More"; its tooltip gives each step's range |

Heat cells are quantised over the whole grid, not per row, so rows can be
compared: 0 is `--bn-heat-0`; values above zero fall into four equal-width
bins of `1..max` and take `--bn-heat-1` to `--bn-heat-4`. With `rows: 0` the
grid and legend are omitted and the totals strip stands alone.

Week view:

```text
┌────────────────────────────────────────────────────────────────┐
│ Activity                                      [ Day | Week ]   │
│ Last 7 days                                 1,542 detections   │
│                                                                │
│   303                                                          │
│   ██                                 ██                        │
│   ██            ██         ██        ██        ██       162    │
│   ██    ▅▅      ██         ██        ██        ██       ██     │
│  Sun    Mon     Tue        Wed       Thu       Fri     Today   │
└────────────────────────────────────────────────────────────────┘
```

| Element | Data | Notes |
|---|---|---|
| Heading line | config `days` | "Last 7 days", "Last 14 days", "Last 30 days" |
| Total | sum of the columns | |
| Columns | `days: 7`: `S.activity.days`; 14 or 30: `birdnet_go/activity/range` | One hue, at most 24 px wide, 120 px plot height, baseline hairline |
| Value labels | – | On the highest column and on today only |
| Day labels | `date` | Weekday for 7 days; day of month for 14 and 30, every second or fifth label as width requires; today reads "Today" in medium weight |

Pressing a column switches to the day view on that date.

Accessibility, both views: the chart is a `role="grid"` with one tab stop
and arrow-key movement between cells or columns; the focused mark shows the
same tooltip as hover ("American Crow, 7 to 8 AM: 22 detections",
"Tuesday 22 December: 199 detections"). A visually hidden `<table>` holds
the same numbers with row and column headers. The chart has an `aria-label`
summarising it ("Detections by hour for today. Busiest hour 9 to 10 AM with
64.").

States:

| State | Content |
|---|---|
| Loading | Heading, toggle, a skeleton strip and `rows` skeleton rows |
| Loading another date or range | The previous chart at 60% opacity |
| Empty day | The date stepper, hour axis and sun markers stay; the plot area reads "No detections on Friday 25 December" |
| Empty week | Axis and day labels stay; "No detections in the last 7 days" |
| Command failed | "Could not load this day" with "Try again"; the stepper stays usable |
| Offline, Error, Guest | §17.6 |

### 18.5 Stats card

Headline numbers as a row of stat tiles. Default title: none.

```text
Wide                                             Narrow
┌───────────┬───────────┬───────────┬─────────┐  ┌────────────┬───────────┐
│ 162       │ 8         │ 21        │ 64      │  │ 162        │ 8         │
│ Detections│ Species   │ Species   │ Species │  │ Detections │ Species   │
│ today     │ today     │ this week │ all time│  │ today ╱╲╱  │ today     │
│ ╱╲_╱╲╱    │           │           │         │  ├────────────┼───────────┤
└───────────┴───────────┴───────────┴─────────┘  │ 21         │ 64        │
                                                 │ Species    │ Species   │
                                                 │ this week  │ all time  │
                                                 └────────────┴───────────┘
```

Tiles sit in `repeat(auto-fit, minmax(min(100%, 112px), 1fr))`, separated by
hairlines. Labels wrap to two lines; nothing is truncated.

| Tile key | Value | Label |
|---|---|---|
| `detections_today` | `S.summary.detections_today` | "Detections today" |
| `species_today` | `S.summary.species_today` | "Species today" |
| `new_species_today` | `S.summary.new_species_today.length` | "New species today"; a star icon beside the value when it is above zero, and the tooltip lists the names |
| `detections_week` | `S.summary.detections_week` | "Detections this week" |
| `species_week` | `S.summary.species_week` | "Species this week" |
| `species_total` | `S.summary.species_total` | "Species all time" |

- Values are locale-formatted, compact from 10,000 ("12.9K"), in the Figure
  size with proportional figures. A `null` value shows an en dash.
- With `show_trend`, the `detections_today` tile carries a sparkline of
  `S.activity.days`: a 2 px line in `--bn-text-2` with today's point as a
  4 px-radius dot in `--bn-accent`, 28 px tall, no axis. Its tooltip and
  hidden table give the seven values.
- Pressing a tile opens the more-info dialog of the hub sensor with the same
  key ([§15.5](#155-cards-editors-and-registration)).

States: loading shows skeleton tiles for the configured keys; there is no
empty state (zeros are valid values); offline, error and guest per §17.6.

### 18.6 Server card

Whether BirdNET-Go is well. Default title: "BirdNET-Go server".

```text
┌───────────────────────────────────────────────┐
│ BirdNET-Go server                             │
│ ✔ Online                                      │
│ Up 10 days 7 hours, since 16 December 2:15 AM │
│                                               │
│ CPU      ▮▮▮▯▯▯▯▯▯▯▯▯▯▯▯▯▯▯▯▯            12%  │
│ Memory   ▮▮▮▮▮▮▮▯▯▯▯▯▯▯▯▯▯▯▯▯            36%  │
│ Disk     ▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▯▯▯▯      ⚠     80%  │
│          9.2 GB free of 48.9 GB               │
│                                               │
│ Version 20260716                              │
│ Database connected                            │
│ Access: password                              │
└───────────────────────────────────────────────┘
```

At narrow width each meter's bar drops under its name and figure. Detail
lines wrap.

Status line (`bn-status`), first match wins:

| Condition | Tone, icon and text |
|---|---|
| `server.online` is false | `bad`: "Offline", then "Last seen 12 minutes ago" and the cause by `server.error.code`: "Home Assistant cannot reach BirdNET-Go", "BirdNET-Go did not answer in time", "BirdNET-Go rejected the password", "BirdNET-Go reported an error" |
| `server.stream_connected` is false | `warn`: "Online, live updates reconnecting", then "New detections may arrive late" |
| `server.audio_stream_connected` is false | `warn`: "Online, sound levels reconnecting" |
| otherwise | `good`: "Online" |

Offline and stream-disconnected are different states with different icons
and words; neither relies on colour.

| Element | Data | Notes |
|---|---|---|
| Uptime | `server.started_at` | "Up 10 days 7 hours" (two largest units), refreshed each minute, then "since" and the local date and time. Omitted when `null` or offline |
| CPU meter | `server.cpu_percent` | `bn-meter` |
| Memory meter | `server.memory_percent` | |
| Disk meter | `server.disk_used_percent` | Second line: `disk_free_gb` "free of" `disk_total_gb` |
| Version | `server.version` | |
| Database | `server.database_status` | |
| Access | `entry.access_mode` | "Access: open", "Access: password", or "Access: guest (limited)" with a `warn` icon |

Meter thresholds, the same for all three: below 75% the fill is
`--bn-accent`; from 75% `--bn-warn` with a warning icon beside the figure;
from 90% `--bn-bad` with an error icon. The track is `--bn-track`. Figures
are whole percentages, tabular.

`show_resources: false` removes the meters; `show_details: false` removes
the version, database and access lines.

States:

| State | Content |
|---|---|
| Loading | Skeleton status line, three meter rows, three detail lines |
| Offline | The status line as above; meters and uptime are removed, not greyed, because their values are not current; detail lines stay |
| Guest | As ready, plus under the access line: "Sources and sound levels are hidden. Add the password in the integration to see them." |
| Error | §17.6 |

## 19. File ownership per issue

One issue owns each file. Other issues do not edit it, except for the
additive cases listed under [§19.3](#193-shared-files).

### 19.1 Backend, tooling and docs

| Path | Owner |
|---|---|
| `docs/architecture.md`, `frontend/src/types/contract.ts` | P0-3 (#3); later changes by whichever issue needs them, with both files in step |
| `docs/api-contract.md`, `tests/fixtures/`, `scripts/capture.py` | P0-1 (#1) |
| `tests/mock_server/`, `scripts/develop` | P0-4 (#4); additive extensions per §19.3 |
| `custom_components/birdnet_go/api/` (replaces `api.py`), `tests/api/` | B1 (#5) |
| `__init__.py`, `const.py`, `runtime.py`, `coordinator.py`, `sources.py`, `entity.py`, `manifest.json` (dependencies), `strings.json`, `translations/en.json`; stubs of §2.4; removal of `stream.py` and `audio_stream.py`; `tests/test_init.py`, `tests/test_coordinator.py`, `tests/test_sources.py`, `tests/test_registry_ids.py`, shared fixtures in `tests/conftest.py` | B2 (#6) |
| `config_flow.py`, `migration.py`, `tests/test_config_flow.py`, `tests/test_migration.py` | B3 (#7) |
| `sensor.py`, `binary_sensor.py`, `icons.json`, `tests/test_sensor.py`, `tests/test_binary_sensor.py`, `tests/snapshots/test_sensor.ambr`, `tests/snapshots/test_binary_sensor.ambr` | B4 (#8) |
| `event.py`, `image.py`, `tests/test_event.py`, `tests/test_image.py` | B5 (#9) |
| `websocket_api.py`, `http.py`, `services.py`, `services.yaml`, `tests/test_websocket_api.py`, `tests/test_http.py`, `tests/test_services.py` | B6 (#10) |
| `diagnostics.py`, `repairs.py`, `quality_scale.yaml`, `tests/test_diagnostics.py`, `tests/test_repairs.py`, `tests/snapshots/test_diagnostics.ambr` | B7 (#11) |
| Whatever legacy tests and legacy fixtures (`tests/fixtures/*.json`) remain, coverage gaps anywhere, leftover compatibility blocks | B8 (#12) |
| `README.md`, `blueprints/`, user documentation under `docs/` | D1 (#21) |
| `.github/workflows/release.yml`, `hacs.json`, `manifest.json` (`version`), `CHANGELOG.md` release sections | D3 (#23) |

### 19.2 Frontend

| Path | Owner |
|---|---|
| `frontend/` scaffold: `package.json`, lockfile, configs, `index.html`, `src/index.ts`, `src/types/ha.ts`, `src/data/`, `src/util/`, `src/localize/localize.ts`, `src/localize/languages/en/common.json`, `src/styles/`, `src/cards/base-card.ts`, `src/cards/base-editor.ts`, placeholder `index.ts` in every card folder and in `src/strategy/`, `src/demo/`; `custom_components/birdnet_go/frontend.py`, `tests/test_frontend.py`; `.github/workflows/frontend.yml`; `.gitignore` entry for `www/` | F1 (#13) |
| `frontend/src/components/`, `frontend/src/cards/detection/`, `languages/en/detection.json`; refinements to `src/styles/` | F2 (#14) |
| `frontend/src/cards/species/` (card, editor, species dialog), `languages/en/species.json` | F3 (#15) |
| `frontend/src/cards/sources/`, `languages/en/sources.json` | F4 (#16) |
| `frontend/src/cards/activity/`, `languages/en/activity.json` | F5 (#17) |
| `frontend/src/cards/stats/`, `frontend/src/cards/server/`, `languages/en/stats.json`, `languages/en/server.json` | F6 (#18) |
| `frontend/src/strategy/`, `languages/en/strategy.json`, `examples/dashboard.yaml` | F7 (#19) |
| `frontend/**/*.test.ts` not written with their module, `frontend/e2e/`, `frontend/playwright.config.ts`, `docs/images/` | F8 (#20) |

The species dialog is opened by other cards through a function exported
from `cards/species/dialog.ts`:
`showSpeciesDialog(element, {entryId, scientificName})`. F1's placeholder
exports a no-op with that signature, so F2 and F5 can call it before F3
lands.

### 19.3 Shared files

- **Every pull request keeps `main` green.** An issue that rewrites a module
  keeps any old names that not-yet-rewritten modules still import, in a
  block marked `# Legacy, remove with <issue>`. The last consumer's issue
  removes the block; B8 removes whatever is left. In particular B1 keeps
  `BirdNetClient`, `BirdNetApiError` and `BirdNetAuthError` importable from
  `api` until B2 and B3 have landed, and B2 keeps the v1 `CONF_*` constants
  until B3 has landed.
- **Legacy tests.** The issue that removes or rewrites a module also
  removes or rewrites the old tests that import it
  (`tests/test_stream_parsing.py`, `tests/test_audio_levels.py` and
  `tests/test_coordinator_logic.py` go with B2). New tests use the Home
  Assistant harness and the `mock_birdnet` fixture; none builds an object
  with `__new__`.
- **Merge order.** B1, then B2, then B3–B7 in any order; F1 any time. B3's
  options flow reads `entry.runtime_data.sources` and its migration is
  imported by B2's `__init__.py`, so B3 rebases on B2 before it merges even
  if the two are developed side by side.
- **`__init__.py`** belongs to B2. Because B2 creates the stubs of §2.4,
  B4–B7 need no edit there. Two exceptions, each one import or call at the
  place B2 marks with a comment: B3 adds
  `from .migration import async_migrate_entry`; F1 adds the two
  `frontend.async_register` / `async_unregister` calls if `frontend.py`
  lands after B2 (if F1 lands first, B2 keeps its calls).
- **`const.py`** belongs to B2 and is written from Appendix A. An issue
  that lands before B2 and needs a constant adds it with the Appendix A name
  and value.
- **`strings.json` and `translations/en.json`** belong to B2, which writes
  every key of Appendix B. Later issues change only the text under their own
  keys: B3 `config` and `options`, B4 `entity.sensor` and
  `entity.binary_sensor`, B5 `entity.event` and `entity.image`, B6
  `services` and `exceptions`, B7 `issues`.
- **`icons.json`** belongs to B4, including the `services` block.
- **`tests/conftest.py`**: B2 adds `mock_config_entry` (a v2 entry pointing
  at `mock_birdnet.url`) and `init_integration` (sets it up and returns the
  entry). Others add fixtures only in their own test modules.
- **`tests/mock_server/`**: extensions are additive (new `MockConfig`
  fields with defaults that keep current behaviour, new control methods).
  Known gaps and who fills them: a sound-card source in the listings and
  level frames (B2); `species/daily` for past dates and `species` on
  `time/daily` (B6); `503` with `Retry-After` and `Range` on media (B6).
- **`pyproject.toml`**: an issue that rewrites a module listed in the
  relaxed mypy override removes that module from the list.

## 20. Decisions on open questions, and what stays open

### 20.1 Decisions

| Question (from `api-contract.md` and the plan) | Decision | Where |
|---|---|---|
| Is guest mode kept? | **Kept, minimal: hub-level only.** See below. | §3.1, §6.3 |
| How is the access mode detected? | An anonymous `app/config` probe (`accessAllowed`, `privateMode`, `basicEnabled`), with a `health` check before trusting `guest`. `auth/status` is never used. | §3.2 |
| Bearer tokens | Removed. The v1 `token` is dropped by migration and no `Authorization` header is ever sent. | §3.4, §8.2 |
| Session lifetime differs between builds | Always `rememberBrowser: true`; re-login once on any `401`; reauth only if that login fails. | §3.3 |
| Cookie name differs between builds | Never referenced; the client keeps a private cookie jar. | §3.2 |
| CSRF | Not implemented: v1.0 sends no unsafe request except login and logout. | §3.4 |
| `basePath` | The configured URL may contain a path; the login `redirectUrl` is joined to the origin. No proxy headers are sent. | §3.2, §8.1 |
| Login username | The constant `birdnet-client`. | §3.2 |
| `settings/realtime`, `system/info` need a session | Neither is used. Discovery uses `system/audio/sources` (with `streams/sources` as fallback); "started" comes from `health`. | §5.1, §7.2 |
| Sources have three kinds of id; analytics names repeat | `SourceRegistry`: key is the name slug, persisted with its registry ids; analytics counts are summed by name. | §6 |
| `streams/sources` lacks sound cards | `system/audio/sources` and audio-level frames supply them in privileged modes. | §6.2 |
| `streams/sources.state` is unreliable | Not parsed. A source is "present" if listed and "recently active" from its detections. | §4.5, §6.5 |
| New species: `daysSinceFirstSeen` is `omitempty` | `isNewSpecies` is true, `daysSinceFirstSeen` absent or 0, once per species per day. | §7.4 |
| `species/daily.is_new_species` is a window flag | "New today" needs the flag **and** an absent `days_since_first_seen`. | §4.4 |
| "This week" showed all-time counts | Date-ranged `species/summary` and `time/daily` over the last 7 server-local days. | §7.2 |
| `POST /detections/search` is missing on `20260716` | Not used; `GET /detections` with filters. | §5.1 |
| Media needs the session in private mode | All media goes through the Home Assistant proxy. | §11 |
| SSE `timestamp` is the send time, not the detection time (found while writing this spec) | `detected_at` is `date` + `time`. | §4.3 |
| Mutating actions (review, lock, delete) | Not in v1.0. | §20.2 |

**Guest mode: kept, minimal.** A guest can read only public endpoints, with
source names stripped; a server in private mode gives a guest nothing at
all. Two options were weighed:

- *Drop it*: require a password whenever `accessAllowed` is false. Simpler,
  but an entry on a server that later enables security without private mode
  would fail outright, and a station that deliberately allows anonymous
  reads could not be added at all.
- *Support it fully*: per-source entities keyed by registry id with
  anonymous names. Those keys would differ from the name-based keys used
  once a password is added, so every entity would be duplicated or orphaned
  at that moment; REST detections could not be attributed to a source at
  all; and the names ("camera-e0f5dcab") would mean nothing to the user.

The decision is the narrow middle: guest mode exists only where the server
allows it (`privateMode` false), gives the hub device with its sensors,
event and image entities and every card except per-source content, creates
no source devices, opens no audio-level stream, and raises a `guest_mode`
repair issue that points at Reconfigure. The cost is small: the registry is
inert, two streams and one poll request are skipped, and `source` is `null`
in payloads. Guest behaviour has been verified only against the mock, which
implements upstream's stripping rules from source; no real server was
observed in that mode.

### 20.2 Deferred to after v1.0

- Review, lock, delete and species correction (need CSRF handling and
  mutating services).
- Live audio and the HLS stream.
- Spectrogram size variants (`size`, `width`); the proxy requests the
  default rendering.
- A fixable repair flow that collects the password in place.
- Translations other than English.
- OAuth sign-in to BirdNET-Go.

### 20.3 Still unverified

Each is designed to degrade safely; the named issue confirms it.

| Item | Risk if the assumption is wrong | Confirmed by |
|---|---|---|
| `confidence=>=NN` on `GET /detections` is taken from upstream `main`, not observed on `20260716` | None for correctness: the client filters again. `total` may overcount. | B1 against the mock; D4 live |
| `isNewSpecies: true` has never been observed live (no new species on capture day) | New-species events would not fire | D4, by watching a real first detection or a test species |
| Media `Range` support and `503` + `Retry-After` are from upstream source | Seeking falls back to full download; "still saving" shows as an error | B6 (mock), D4 (live) |
| Sound cards: `type` `audio_card` and their id format are from upstream source | The device model reads "Audio source"; ids are opaque to the registry anyway | B2 (mock), D4 if a sound card is available |
| `system/audio/sources` in a server with security switched off | Falls back to `streams/sources`; sound cards then appear only once they produce a level frame or a detection | B1 |
| Guest-mode stripping on a real server | Guest mode shows less than specified, never more | Not planned; the reference server is private |
| The version string of tagged releases (the capture is a nightly build date) | `unsupported_version` is simply never raised | D4 |
| `health.timestamp` carries the server's offset on every build | "Today" would follow Home Assistant's time zone instead (fallback when the offset is missing) | B2 |

## Appendix A: Constants

`const.py`. Names and values are part of the contract between modules.

```python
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
LOGIN_RATE_LIMIT_MIN = 30

# Media proxy
MEDIA_SIGN_HOURS = 24
MEDIA_SIGN_REUSE_HOURS = 12
MEDIA_CACHE_BYTES = 32 * 1024 * 1024
MEDIA_CACHE_ITEM_BYTES = 4 * 1024 * 1024
MEDIA_CONCURRENCY = 4
MEDIA_RELAYS = 8
MEDIA_WRITE_TIMEOUT = 30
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
EVENT_TYPES = [...]  # the four above

# Recent rows searched for a pushed detection's year and season flags
TRACKING_LOOKUP_LIMIT = 20
```

`api/` does not import `const.py`; it defines the few values it needs
(`LOGIN_USERNAME`, timeouts, backoff) itself and `const.py` re-exports them
where the rest of the integration wants them.

## Appendix B: Translation keys

`strings.json`. B2 writes all of these; the text is the owner's to refine
([§19.3](#193-shared-files)).

| Section | Keys |
|---|---|
| `config.step` | `user` (`url`, `verify_ssl`), `credentials` (`password`), `reauth_confirm` (`password`), `reconfigure` (`url`, `verify_ssl`, `password`, `remove_password`); each with `title`, `description`, `data`, `data_description` |
| `config.error` | `invalid_url`, `cannot_connect`, `timeout`, `ssl_error`, `not_birdnet_go`, `invalid_auth`, `rate_limited`, `unknown` |
| `config.abort` | `already_configured`, `oauth_only`, `reauth_successful`, `reconfigure_successful` |
| `options.step.init` | `excluded_sources`, `min_confidence`, `audio_level_interval`, `register_cards`, with `data_description` |
| `entity.sensor` | `species_today`, `species_week`, `species_total`, `detections_today` (hub and source share the key), `new_species_today`, `last_detection`, `top_species_today`, `last_new_species`, `cpu_usage`, `memory_usage`, `disk_free`, `disk_used`, `started`, `version`, `database_status`, `last_species`, `last_confidence`, `last_heard`, `sound_level` |
| `entity.binary_sensor` | `online`, `stream_connected`, `recently_active`, `audio_clipping` |
| `entity.event` | `detection`, with `state_attributes.event_type.state`: `detection`, `new_species`, `new_this_year`, `new_this_season` |
| `entity.image` | `last_detection_image`, `last_spectrogram` |
| `issues` | `guest_mode`, `unsupported_version`, `auth_unsupported`; each with `title` and `description` |
| `services` | `get_detections`, `get_daily_summary`, `get_species_summary`; each with `name`, `description` and `fields` (`config_entry_id`, plus the fields of §12) |
| `exceptions` | `entry_required`, `entry_not_found`, `entry_not_loaded`, `unknown_source`, `source_not_supported`, `invalid_date_range`, `server_unavailable` |

Service icons (`icons.json`, `services`): `get_detections` `mdi:bird`,
`get_daily_summary` `mdi:calendar-today`, `get_species_summary`
`mdi:format-list-numbered`.
