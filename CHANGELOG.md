# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### In progress: v1.0 refresh

A full refresh to v1.0 is underway: bundled Lovelace cards, a WebSocket API,
authenticated media, access-mode-aware setup, and breaking changes to
authentication and the uptime sensor. Tracking issue:
[#25](https://github.com/whitesidest/birdnet-go-ha/issues/25). Entries will be
grouped under Added, Changed, Deprecated, Removed, Fixed and Security as
changes land.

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

[Unreleased]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/whitesidest/birdnet-go-ha/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/whitesidest/birdnet-go-ha/releases/tag/v0.1.0
