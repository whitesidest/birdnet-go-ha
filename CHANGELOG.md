# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0b2] - 2026-12-26

### Security

- After BirdNET-Go rejects the stored password, the integration no longer
  posts it again on every expired session; it waits for reauth or a reload.
  A rate-limited login (`429`) now waits at least 30 seconds, or longer if the
  server asks.
- Logout no longer follows redirects, so the session cookie cannot be sent on
  to another host.
- Reconfigure reuses the stored password only for the same scheme, host and
  port, and only if certificate verification is not being turned off;
  otherwise it asks for the password again.
- The media proxy caps concurrent audio relays per server (8; further requests
  get `503` with `Retry-After`) and drops listeners that stall for 30 seconds.
- Media identifiers are validated with full matches: a trailing newline or
  surrounding spaces are refused, and species names are normalised before
  caching.
- Releases: the build runs in a read-only job, only a separate publish job can
  write, every GitHub Action is pinned to a commit SHA, and the release zip
  carries a build provenance attestation. Vitest is updated to 4.1 to clear
  the npm audit advisories.

### Fixed

- `birdnet_go/media/sign` signs the valid paths of a batch and leaves out the
  invalid ones instead of failing the whole request; species whose names the
  proxy would refuse get `image: null` and show the placeholder.
- Media requests ask for uncompressed responses, and a compressed body is no
  longer relayed with the compressed `Content-Length` or `Content-Range`.

## [1.0.0b1] - 2026-12-26

First beta of 1.0, a full refresh of the integration. **Read "Breaking changes"
before upgrading from 0.2.0.**

### Breaking changes

- **API token removed.** Setup now asks for the server URL and, if the server
  requires it, the BirdNET-Go password. A stored token is discarded when the
  entry is migrated, and a server that needs a password asks you to sign in
  again. Downgrading to 0.2.0 after the migration is not supported.
- **The uptime sensor is gone.** A "Started" timestamp sensor replaces
  `sensor.*_uptime`; update dashboards, automations and templates that use it.
- **LAN-only media URL attributes removed.** `thumbnail_url`,
  `spectrogram_url` and `clip_url` pointed straight at the BirdNET-Go server.
  Use the new image entities or the cards instead.
- **Other attributes trimmed.** `image_attribution` and `image_license` are
  now shown by the cards; `stream_url`, `enabled` and `models` are removed from
  "Recently active" (`source_type` remains); `timestamp` on detection sensors is
  now `detected_at`; `days_this_year`, `days_this_season` and `current_season`
  remain only in bus event data; `environment` and `build_date` on "Online" are
  now in diagnostics.
- **Minimum Home Assistant is 2025.2.0** (was 2024.6.0).

### Added

- Six bundled Lovelace cards (latest detection, species, sources, activity,
  stats and server), each with a visual editor and light and dark themes, plus
  a species detail dialog with spectrogram playback. They are registered
  automatically; an option turns that off.
- A `custom:birdnet-go` dashboard and view strategy, and an example dashboard.
- Sign-in with a password, guest access, reauthentication and reconfiguration.
  The server can be given as a URL, including HTTPS and a base path.
- Media served through Home Assistant with signed URLs, so photos,
  spectrograms and clips work away from the LAN.
- `image` entities for the latest detection's photo and spectrogram, and
  `event` entities for detections, new species, and firsts of the year and
  season.
- Sensors: top species today, last new species, disk used, started, and
  per-source detections today.
- Response services `birdnet_go.get_detections`, `get_daily_summary` and
  `get_species_summary`, and a WebSocket API for the cards.
- Diagnostics download, and repair notices for guest access, unsupported server
  versions and unsupported sign-in methods.
- Options to choose which sources to monitor.
- Release zips installed through HACS.
- A blueprint for new-species notifications with the bird's photo.

### Changed

- Audio sources are identified across renamed or re-addressed streams and
  include sound cards, not only RTSP streams. Existing entities keep their ids.
- Entity names and icons are translatable, and long species lists are no longer
  written to the recorder.
- Bus events carry `entry_id`, `detected_at` and `is_new_species` in addition to
  their 0.2.0 keys.

### Fixed

- New-species events never fired.
- "Species this week" reported all-time counts.
- Long audio clips are no longer cut off after 30 seconds, and slow listeners no
  longer hold up photos and spectrograms.
- Reconfigure no longer sends the stored password to the browser: leave the
  field empty to keep it, or tick "Remove the stored password".
- Times on past dates are right across daylight saving changes.
- Reauthentication and reconfiguration load the integration once instead of
  twice.

## [0.2.0] - 2026-09-01

### Added

- Per-source **sound level** and **audio clipping** entities, replacing the
  `*_sound_level` sensors that BirdNET-Go's MQTT output used to provide.
  Sourced from `/api/v2/streams/audio-level`.
- Options flow setting for the audio level update interval (default 10 seconds,
  `0` disables the entities).
- Table-ready species lists on the daily and weekly species sensors.

### Changed

- Audio level messages are aggregated in memory and published as a window peak
  every interval rather than written per message (~16/s), so clipping latches
  for the window.
- The SSE connect, parse and backoff loop is shared by the detection and audio
  level streams.

### Fixed

- The live stream's `new_detection` `eventType` and its embedded bird image are
  now handled.
- Manifest key order fixed for hassfest; HACS brand assets added.

## [0.1.1] - 2026-09-01

### Fixed

- Per-source sensors no longer sit at `unknown` after a restart. The coordinator
  seeds per-source state from `/api/v2/detections/recent`, filling only gaps so
  live push data is never overwritten.

## [0.1.0] - 2026-09-01

First release.

### Added

- Live push over `GET /api/v2/detections/stream` (SSE) with reconnect and
  exponential backoff.
- One device per microphone, keyed on the stream name so re-addressing a camera
  does not orphan entities.
- Per-source last species, confidence and last heard, plus recently-active state.
- Server-level species and detection counters, new-species-today, and
  diagnostics sensors (CPU, memory, disk, uptime, version, database status).
- `birdnet_go_detection` and `birdnet_go_new_species` events for automations.
- Species breakdowns exposed as a table-ready `species` attribute.

[Unreleased]: https://github.com/whitesidest/birdnet-go-ha/compare/v1.0.0b2...HEAD
[1.0.0b2]: https://github.com/whitesidest/birdnet-go-ha/compare/v1.0.0b1...v1.0.0b2
[1.0.0b1]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.2.0...v1.0.0b1
[0.2.0]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/whitesidest/birdnet-go-ha/releases/tag/v0.1.0
