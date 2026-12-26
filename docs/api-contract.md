# BirdNET-Go v2 API contract

What the integration may rely on, as captured from a live server and checked
against upstream source (`tphakala/birdnet-go`, `main` as of 2026-12-23). This
file is the source of truth for the v1.0 refresh; where it disagrees with the
plan in the tracking issue, this file wins.

- **Captured server:** build `20260716` (`/api/v2/health` `version`,
  `build_date` 2026-07-16). Upstream `main` is newer; differences that matter
  are called out below.
- **Fixtures:** `tests/fixtures/v2/{guest,auth,auth_flow}/`, indexed by
  `tests/fixtures/v2/manifest.json` (status code, content type, truncation per
  request). Regenerate with `scripts/capture.py` (see
  `tests/fixtures/README.md`).
- **Caveat on guest mode:** the reference server sits behind a tunnel that
  reaches BirdNET-Go from a private address, so its subnet bypass treats
  *every* request as authenticated. The `guest/` fixtures therefore show the
  bypass ("open") view, not the anonymous view. Guest-mode behaviour below
  comes from upstream source, not observation.

All paths are relative to the server root plus any reverse-proxy prefix (see
[basePath](#basepath)). All bodies are JSON unless noted.

## Access modes

Read `GET /api/v2/app/config` first; it is public in every mode.

| `security.enabled` | `security.accessAllowed` (no credentials) | `security.privateMode` | Mode | What a client without a session gets |
|---|---|---|---|---|
| `false` | `true` | – | **open** | everything |
| `true` | `true` | any | **bypass** (client is in an allowed/local subnet) | everything, as if signed in |
| `true` | `false` | `true` | **password required** | `401` on every route except `app/config`, `auth/login`, `auth/callback` and HLS live audio |
| `true` | `false` | `false` | **guest** (public read) | the ❌ routes below, with source details stripped; ✅ routes `401` |

Upstream gates the whole API with `PrivateModeAuth` when `privateMode` is on
(`isPrivateModeExempt` in `internal/api/v2/audio_facade.go`). The reference
server runs with `privateMode: true` but is reached through the bypass, so it
reports `accessAllowed: true`.

`GET /api/v2/auth/status` reports `{"authenticated": true, "auth_method":
"BrowserSession"}` under bypass even without a cookie and even right after
`POST /auth/logout`, so it cannot tell bypass from a real session. Use
`app/config` for mode detection.

## Authentication

### Login (basic auth, the only non-OAuth method)

1. `POST /api/v2/auth/login` with
   `{"username": "<clientid>", "password": "...", "rememberBrowser": true}`.
   - `username` must equal `security.basicauth.clientid` when that is set
     (upstream default `birdnet-client`, which the upstream UI always sends).
     When it is empty the username is ignored: the reference server accepted
     any username.
   - `200` `{"success": true, "message": "Login successful - complete OAuth
     flow", "username", "timestamp", "redirectUrl":
     "/api/v2/auth/callback?code=<code>&redirect=%2Fui%2F"}`
     (`auth_flow/login_ok.json`). `redirectUrl` already carries the basePath.
   - `401` `{"success": false, "message": "invalid credentials", "error_key":
     "errors.auth.invalidCredentials"}` for a wrong password.
   - `400` `error_key: "errors.auth.credentialsRequired"` for a missing field.
   - If auth is not configured at all: `200` with `"Authentication is not
     required on this server"` and no `redirectUrl`.
   - Rate limited (per IP and per peer). Do not retry in a tight loop.
2. `GET <redirectUrl>` **without following the redirect**. It answers `302
   Location: /ui/` and sets the session cookie (`auth_flow/callback.json`).
   The code is single-use and expires quickly; exchange it immediately.
3. Send the cookie on every later request (an `aiohttp` cookie jar with
   `unsafe=True` so IP hosts work).

### Session cookie and lifetime

| | Build `20260716` (observed) | Upstream `main` (source) |
|---|---|---|
| Cookie | `_gothic_session` | `birdnet_session` (gothic cookie only carries OAuth handshakes) |
| Lifetime | `Max-Age=604800` (7 days) whether or not `rememberBrowser` is set | `rememberBrowser: true`: 30 days sliding (renewed at most daily; cookie Max-Age 400 days). `false`: 8 h idle, renewed at most every 15 min |
| Flags | `HttpOnly; Secure; SameSite=Lax; Path=/` (`Secure` because the reference is HTTPS) | same |

Consequences for the integration: always send `rememberBrowser: true`; treat
any `401` from a previously working session as "session expired", log in
again once with the stored password, and only raise a reauth flow if that
login itself returns `401`. A server restart or credential change also ends
sessions.

### Bearer tokens (v0.2.0 behaviour is wrong)

The auth middleware checks an `Authorization` header **first**. Any
`Authorization: Bearer <x>` that is not a live server token gets `401
{"error": "Invalid or expired token"}` even when the request would otherwise
pass through bypass or a session (verified live). Basic-auth users have no API
to obtain such a token (tokens are minted only by the internal OAuth code
exchange and stored server-side). The integration must never send an
`Authorization` header; the v0.2.0 "token" option is removed.

### CSRF

- Safe methods (`GET`, `HEAD`, `OPTIONS`) are never checked.
- `POST /auth/login`, `POST /auth/logout` and `/auth/callback` are exempt.
- Any other `POST`/`PUT`/`PATCH`/`DELETE` needs header `X-CSRF-Token` equal to
  the `csrf` cookie. `app/config` returns the token as `csrfToken` and sets the
  cookie (30 min). Without it: `403 {"message": "Invalid CSRF token"}`; with
  it the request reaches the router (`auth_flow/csrf_probe.json`: the probe
  then got `404` because `POST /detections/search` does not exist on
  `20260716`).
- Everything the integration needs today is `GET`, so no CSRF handling is
  required. Future write actions (review, lock) must fetch `app/config` and
  send the token.

### basePath

`app/config.basePath` is the effective prefix the UI is served under:
`X-Ingress-Path` > `X-Forwarded-Prefix` > configured base path > `""`.
Verified: the same request with `X-Forwarded-Prefix: /birdnet` returned
`"basePath": "/birdnet"` (`*/app_config_forwarded_prefix.json`). The
integration should accept a base URL that includes a path
(`https://host/birdnet`) and join every API path onto it; it must not send
those headers itself.

## Endpoints

Auth column: ❌ public in normal mode (still needs a session when
`privateMode` is on), ✅ always needs a session or bypass. Fixture names are
under `tests/fixtures/v2/<mode>/`.

| Method & path | Params | Auth | Fixture |
|---|---|---|---|
| `GET /api/v2/app/config` | – | public in every mode | `app_config` |
| `GET /api/v2/health` | – | ❌ | `health` |
| `GET /api/v2/ping` | – | ❌ | `ping` |
| `POST /api/v2/auth/login` | JSON body above | public | `auth_flow/login_*` |
| `GET /api/v2/auth/callback` | `code`, `redirect` | public | `auth_flow/callback` |
| `POST /api/v2/auth/logout` | – | ✅ (CSRF exempt) | `auth_flow/logout` |
| `GET /api/v2/auth/status` | – | ✅ | `auth_status` |
| `GET /api/v2/system/info` | – | ✅ | `system_info` |
| `GET /api/v2/settings/realtime` | – | ✅ (`/settings/:section`) | `settings_realtime` (rtsp block only) |
| `GET /api/v2/streams/sources` | – | ❌ (names anonymized for guests) | `streams_sources` |
| `GET /api/v2/system/audio/sources` | – | ✅ | `audio_sources` |
| `GET /api/v2/detections/recent` | `limit` (default 10, max 1000) | ❌ (source stripped for guests) | `detections_recent` |
| `GET /api/v2/detections` | see below | ❌ (source stripped for guests) | `detections*` |
| `GET /api/v2/analytics/species/daily` | `date` (default today), `min_confidence` (percent), `limit` | ❌ | `species_daily` |
| `GET /api/v2/analytics/species/summary` | `start_date`, `end_date` (both optional; omitted = all time) | ❌ | `species_summary_all`, `species_summary_week` |
| `GET /api/v2/analytics/sources` | `start_date`, `end_date` optional | ❌ (names anonymized for guests) | `analytics_sources*` |
| `GET /api/v2/analytics/time/daily` | `start_date`, `end_date`, `species` optional | ❌ | `time_daily` |
| `GET /api/v2/analytics/sun` | `date`, or `start_date`/`end_date` | ❌ | `sun`, `sun_range` |
| `GET /api/v2/sse/status` | – | ❌ | `sse_status` |
| `GET /api/v2/detections/stream` | – (SSE) | ❌ (sanitized for guests), rate limited | `sse_detections` |
| `GET /api/v2/streams/audio-level` | – (SSE) | ❌ (names anonymized for guests), per-client connection cap | `sse_audio_level` |
| `GET /api/v2/media/image/{scientific name}` | – | ❌ | status only (image/jpeg) |
| `GET /api/v2/spectrogram/{id}` | – | ❌ | status only (image/png) |
| `GET /api/v2/media/audio?id={id}` | – | ❌ | status only (`audio/wav`, ~3 MB) |

### Response notes

**`app/config`** – `csrfToken`, `security{enabled, accessAllowed,
authConfig{basicEnabled, enabledProviders[]}, publicAccess{liveAudio},
privateMode}`, `version` (same as health), `basePath`, UI prefs, `sentry`
(redacted in fixtures), `projectLinks`. `freshInstall`/`newVersion` only with
access. Sent with `Cache-Control: no-store`.

**`health`** – `status` (`healthy`), `version`, `build_date`, `environment`,
`database_status`, `uptime` (Go duration string), `uptime_seconds` (float),
`timestamp` (server-local RFC 3339), `system{cpu_usage, memory{...},
disk_space{...}}`. Uptime is a float of seconds; derive a "started"
timestamp as `timestamp - uptime_seconds`. `system/info` has
`app_start_time` directly but needs auth.

**`detections/recent`** – bare array. **`detections`** – `{data[], total,
limit, offset, current_page, total_pages}`. Params: `queryType`
(`all` default, `hourly`, `species`, `search`), `date`, `hour`, `duration`,
`species` (common or scientific name), `search`, `start_date`, `end_date`,
`source`, `confidence`, `verified`, `locked`, `timeOfDay`, `sortBy`,
`numResults` (page size), `offset`, `includeWeather` (do not use: weather
locates the station).

Detection object (REST): `id, date, time, timestamp, beginTime, endTime,
scientificName, commonName, speciesCode, confidence (0–1), clipName,
modelType, verified, locked, source{id, type, displayName}`, species tracking
(`isNewSpecies`, `daysSinceFirstSeen`, `isNewThisYear`, `isNewThisSeason`,
`daysThisYear`, `daysThisSeason`, `currentSeason`, all `omitempty`), and on
newer builds `model`, `comments`, `originalSpecies`, `timeOfDay`.

**`analytics/species/daily`** – array, snake_case: `scientific_name,
common_name, species_code, count, hourly_counts[24], high_confidence,
max_confidence, first_heard, latest_heard` (`HH:MM:SS`), `thumbnail_url`
(relative), and tracking fields `is_new_species, days_since_first_seen,
is_new_this_year, is_new_this_season, days_this_year, days_this_season,
current_season` (`omitempty`). Sorted by count.

**`analytics/species/summary`** – array: `scientific_name, common_name,
species_code, count, first_heard, last_heard` (RFC 3339), `avg_confidence,
max_confidence, thumbnail_url`. **Without dates it is all-time.** v0.2.0's
"this week" counts used it undated, which is why they were all-time; pass
`start_date`/`end_date` (`YYYY-MM-DD`, inclusive).

**`analytics/sources`** – `{sources: [{id, name, count}]}`; `id` is the
database source id as a string. The same `name` can appear under several ids
(a source re-created over time: the reference shows two "Deck" rows). Sum by
name or map ids; do not key on name alone. `v2only` (legacy DB returns `[]`).

**`analytics/time/daily`** – `{start_date, end_date, data: [{date, count}],
total}`, newest first.

**`analytics/sun`** – `{date, sunrise, sunset, civilDawn, civilDusk,
available}`; times are **minutes after local midnight**. A range collapses to
its midpoint (`sun_range.json` returned the middle date). `available: false`
on polar day/night or missing SunCalc. Fixture times are canned.

**`streams/sources`** – `{sources: [{id, name, type, state}]}`; stream types
only (rtsp, http, hls, rtmp, udp), not sound cards. `id` is the registry id
(`rtsp_<hash>`). `state` read `inactive` for all three streams while they were
producing detections; do not use it for availability. `system/audio/sources`
has the same shape including sound cards but needs auth.

**`settings/realtime`** – full realtime settings (MQTT, BirdWeather, etc.:
secrets, hence the fixture keeps `rtsp` only). Needs auth. Prefer
`streams/sources` for discovery.

### SSE: `GET /api/v2/detections/stream`

Named events (`tests/fixtures/v2/guest/sse_detections.json`):

- `connected` – `{clientId, message, type: "detections"}` once on connect.
- `detection` – one confirmed detection: `id, date, time, timestamp,
  scientificName, commonName, speciesCode, confidence, latitude, longitude,
  clipName, source{id, displayName}, beginTime, endTime, locked, verified?,
  unlikely?, birdImage{url, scientificName, licenseName, licenseURL,
  authorName, sourceProvider}, eventType: "new_detection", isNewSpecies?,
  daysSinceFirstSeen?`. No year/season flags here.
- `pending` – the full current list of in-progress detections (may be `[]`):
  `{species, scientificName, thumbnail, status (active|approved|...),
  firstDetected, audioCapturedAt, lastUpdated (unix s), source (display
  name), sourceID (registry id), bestModelID, hitCount}`.
- `heartbeat` – `{clients, timestamp}` periodically (keep-alive; also `:`
  comment lines may appear).

### SSE: `GET /api/v2/streams/audio-level`

Unnamed `message` events, several per second:
`{type: "audio-level", levels: {<registry id>: {level (0–100), clipping,
source, name}}}`. Keys match `streams/sources` ids.

### Source identifiers (one source, many aliases)

| Where | Field | Example (redacted) |
|---|---|---|
| REST detections | `source.id` / `source.displayName` | `rtsp://192.0.2.10:8554/deck` / `Deck` |
| SSE `detection` | `source.id` / `source.displayName` | `rtsp_e0f5dcab` / `Deck` |
| SSE `pending` | `sourceID` / `source` | `rtsp_e0f5dcab` / `Deck` |
| `streams/sources`, audio-level | `id` / `name` | `rtsp_e0f5dcab` / `Deck` |
| `analytics/sources` | `id` / `name` | `1` / `Deck` |
| `settings/realtime` | `rtsp.streams[].url` / `name` | `rtsp://192.0.2.10:8554/deck` / `Deck` |
| `detections?source=` | accepts analytics id, display name, node name or URI | |

The REST id is the stream URL, which can contain LAN addresses and (depending
on the build) credentials: treat it as sensitive and never put it in entity
attributes or logs. The display name is the only value common to all endpoints when
authenticated, and it is absent for guests (see below). The SourceRegistry
must map URL, registry id, display name and analytics id to one stable key.

## Findings the plan asked for

### `daysSinceFirstSeen` (`omitempty`) vs `isNewSpecies` — confirmed

Both fields are `omitempty` (`int` and `bool`), in REST detections and in the
SSE `detection` event. Upstream sets `daysSinceFirstSeen = DaysSinceFirst`,
counted from *now*, so it is `0`, and therefore **absent**, for any species
first seen today (and absent whenever the tracker is off). v0.2.0's test for
`daysSinceFirstSeen == 0` can never match a present field. `isNewSpecies` is
`true` only on detections whose `date` equals the species' first-seen date,
and absent otherwise. Use `isNewSpecies is True` (plus `isNewThisYear` /
`isNewThisSeason` on REST) to fire new-species events; treat a missing
`daysSinceFirstSeen` as "unknown or 0", never as "not new". Observed: no
species was new on capture day, so no `isNewSpecies` key appears in any
fixture, and every detection carried `daysSinceFirstSeen` (e.g. `163`).

Note the different meaning in `analytics/species/daily`: `is_new_species` there
is the tracker's **window** flag (stays true for the configured "new species"
window, not just the first day).

### Guest-mode source stripping — confirmed from source, not observable live

For unauthenticated clients upstream removes or anonymizes every source label:

- REST `detections/recent`, `detections`, search: the entire `source` object
  is removed (`stripSourceForUnauthenticated`).
- SSE `detection`: `source` reduced to `{id}` (registry id); `pending` items
  get `source: ""` but keep `sourceID`.
- `streams/sources`, audio-level SSE: `name` replaced by an anonymous label
  (`camera-<first 8 chars of id>` for streams, a generic name for sound cards).
- `analytics/sources`: `name` anonymized; `id` kept.

So a guest can count detections per source only via the SSE stream's
`source.id` / registry ids, cannot attribute REST detections to sources, and
cannot learn real names. Per-source entities in guest mode must be keyed by
registry id with anonymous names, or not created. The reference server could
not demonstrate this (bypass), and with `privateMode` on a guest sees no data
at all.

### `/api/v2/streams/sources` availability — available

Present and public on `20260716` and on `main`, anonymized for guests. It
lists stream sources only. It is the right discovery endpoint for non-RTSP
streams; sound cards appear only in `system/audio/sources` (auth) and in the
audio-level stream.

### Session lifetime / remember — see [Session cookie](#session-cookie-and-lifetime)

`20260716`: 7-day cookie, `rememberBrowser` has no visible effect. `main`:
30-day sliding with `rememberBrowser`, 8-hour idle without. Always send
`rememberBrowser: true` and re-login on `401`.

### CSRF — not needed for reads

Only non-exempt unsafe methods need `X-CSRF-Token` (from `app/config`).

### basePath — reported by `app/config`

Honours `X-Ingress-Path` and `X-Forwarded-Prefix`; the login `redirectUrl`
includes it. Support base URLs with a path.

## Differences from the v1.0 plan

- **Token auth removed entirely**, not just migrated: a stale `Authorization`
  header breaks requests that would otherwise succeed.
- **Mode detection** needs `privateMode` as well as `accessAllowed`: with
  `privateMode` there is no guest mode, only password.
- **`auth/status` is not a reliable "am I signed in" probe** under bypass.
- **`settings/realtime` and `system/info` need auth** (the "two endpoints only
  work via subnet bypass"). Use `streams/sources` for discovery and
  `health.uptime_seconds` for the started timestamp.
- **Source keys:** REST and SSE use different ids for the same source (URL vs
  registry id); analytics uses a third (numeric, with duplicate names).
- **`streams/sources.state`** is unreliable for availability.
- **`species/daily.is_new_species`** is window-based, unlike the detection
  flag.
- **Media URLs** (`media/image`, `spectrogram/{id}`, `media/audio?id=`) are ❌
  but still need the session cookie in private mode, so browsers cannot load
  them directly: confirms the plan's authenticated HA media proxy.
- `POST /api/v2/detections/search` documented on `main` does not exist on
  `20260716` (`404`); use `GET /detections?queryType=search`.
