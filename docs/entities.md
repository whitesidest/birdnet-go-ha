# Entity reference

Every entry has one **server** device and one device per **audio source**.
Entity ids below assume an entry titled `BirdNET-Go` and a source named *Deck*
(`sensor.deck_...`). A second server is titled `BirdNET-Go (<host>)`, which
changes its ids, and ids kept from an earlier version or renamed by you stay as
they are. Check Settings → Devices & services for yours.

A source keeps its identity when it is renamed or re-addressed. A source gone
for more than 7 days is removed. Guest mode has no source devices.

## Server entities

| Entity id | Value | Attributes |
|---|---|---|
| `sensor.birdnet_go_species_today` | Distinct species today | `detections`, `species` (list, max 50, not recorded) |
| `sensor.birdnet_go_species_this_week` | Distinct species, last 7 days | `species` (list, max 50, not recorded) |
| `sensor.birdnet_go_species_all_time` | Distinct species ever | |
| `sensor.birdnet_go_detections_today` | Detections today | |
| `sensor.birdnet_go_new_species_today` | Species heard for the first time today | `species` (names, not recorded) |
| `sensor.birdnet_go_last_detection` | Latest bird, any source | [detection attributes](#detection-attributes) |
| `sensor.birdnet_go_top_species_today` | Most detected today | `scientific_name`, `count` |
| `sensor.birdnet_go_last_new_species` | Most recently added species | `scientific_name`, `first_seen` |
| `sensor.birdnet_go_cpu_usage` | % (diagnostic) | |
| `sensor.birdnet_go_memory_usage` | % (diagnostic) | |
| `sensor.birdnet_go_disk_free` | GB (diagnostic) | |
| `sensor.birdnet_go_disk_used` | % (diagnostic) | |
| `sensor.birdnet_go_started` | When the server started (diagnostic) | |
| `sensor.birdnet_go_version` | Server version (diagnostic) | |
| `sensor.birdnet_go_database_status` | Database status (diagnostic) | |
| `binary_sensor.birdnet_go_online` | Server reports healthy | `status` |
| `binary_sensor.birdnet_go_detection_stream` | Live stream connected (diagnostic) | |
| `event.birdnet_go_detection` | Every detection | [event attributes](#event-attributes) |
| `image.birdnet_go_last_detection` | Photo of the latest bird | |
| `image.birdnet_go_last_spectrogram` | Its spectrogram (disabled by default) | |

The `species` rows of the today and week sensors have `species`,
`scientific_name`, `count`, `last`, `conf` (percent) and, on today's, `new`.

## Source entities

| Entity id | Value | Attributes |
|---|---|---|
| `sensor.deck_last_species` | Latest bird | [detection attributes](#detection-attributes) |
| `sensor.deck_last_confidence` | % | |
| `sensor.deck_last_heard` | Timestamp | |
| `sensor.deck_detections_today` | Detections today | |
| `sensor.deck_sound_level` | Peak level 0 to 100 over the last interval | |
| `binary_sensor.deck_recently_active` | Detection in the last 30 minutes | `source_type` |
| `binary_sensor.deck_audio_clipping` | Audio clipped in the last interval (diagnostic) | |
| `event.deck_detection` | This source's detections | [event attributes](#event-attributes) |
| `image.deck_last_detection` | Photo of its latest bird | |
| `image.deck_last_spectrogram` | Its spectrogram (disabled by default) | |

Sound level and clipping exist only when the sound level interval is above 0.

## Detection attributes

`scientific_name`, `species_code`, `confidence` (**percent**), `source`,
`source_key`, `detection_id`, `detected_at`, `is_new_species`,
`days_since_first_seen`, `verified`.

## Event attributes

`event_type`, `detection_id`, `common_name`, `scientific_name`, `species_code`,
`confidence` (**0 to 1**), `source`, `source_key`, `detected_at`,
`is_new_species`, `days_since_first_seen`. See
[event types](automations.md#event-entities).

## Images

Image entities have the standard `entity_picture` and `access_token`
attributes. They show the image of the latest detection and are fetched through
Home Assistant, so they work away from home and in notifications.

## Sound levels and the recorder

BirdNET-Go sends about 16 level messages a second. The integration publishes
only the window's peak every interval (default 10 s); clipping latches for the
window. To keep the levels out of history:

```yaml
recorder:
  exclude:
    entity_globs:
      - sensor.*_sound_level
```
