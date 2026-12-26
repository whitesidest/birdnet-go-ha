# Events, services and automations

## Event entities

The server and each source have an event entity (`event.birdnet_go_detection`,
`event.deck_detection`). Its state is the time of the last event; `event_type`
is one of:

| `event_type` | Meaning |
|---|---|
| `new_species` | Heard for the first time ever (once per species per day) |
| `new_this_year` | First of the year |
| `new_this_season` | First of the season |
| `detection` | Everything else |

Each detection fires exactly one type. Trigger on any state change to hear about
every detection. Detections backfilled after a restart or reconnect do not fire.
For the attributes, see [event attributes](entities.md#event-attributes).

A restart or reload restores the last event, so guard triggers with
`not_from: unavailable` as below. For a notification with a photo, use the
[blueprint](../blueprints/automation/birdnet_go/new_species_notification.yaml)
([import it](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fwhitesidest%2Fbirdnet-go-ha%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fbirdnet_go%2Fnew_species_notification.yaml)).

### A hawk on the deck

```yaml
alias: Hawk on the deck
triggers:
  - trigger: state
    entity_id: event.deck_detection
    not_from: unavailable
    not_to: unavailable
conditions:
  - "{{ 'Hawk' in trigger.to_state.attributes.common_name }}"
  - "{{ trigger.to_state.attributes.confidence > 0.8 }}"
actions:
  - action: light.turn_on
    target:
      entity_id: light.deck
```

### Seasonal arrivals with a photo

```yaml
alias: Seasonal arrivals
triggers:
  - trigger: state
    entity_id: event.birdnet_go_detection
    not_from: unavailable
    not_to: unavailable
conditions:
  - >-
    {{ trigger.to_state.attributes.event_type in
       ['new_this_year', 'new_this_season'] }}
actions:
  - action: notify.mobile_app_your_phone
    data:
      title: Welcome back
      message: "{{ trigger.to_state.attributes.common_name }} has returned."
      data:
        image: "{{ state_attr('image.birdnet_go_last_detection', 'entity_picture') }}"
```

## Bus events

The two events from 0.2.0 keep firing:

- `birdnet_go_detection`: every detection that passes the confidence floor.
- `birdnet_go_new_species`: additionally, for a species new to the server.

```yaml
entry_id: 01JF0000000000000000000000
source: Front Yard        # null in guest mode
source_key: front_yard    # null in guest mode
common_name: American Crow
scientific_name: Corvus brachyrhynchos
species_code: amecro
confidence: 0.84
detection_id: 84998
timestamp: "2026-12-26T09:40:53-08:00"
detected_at: "2026-12-26T09:40:53-08:00"
is_new_species: false
days_since_first_seen: 163    # null when unknown or zero
days_this_year: null          # the live stream does not carry these three
days_this_season: null
current_season: null
```

```yaml
alias: Log new species
triggers:
  - trigger: event
    event_type: birdnet_go_new_species
actions:
  - action: logbook.log
    data:
      name: BirdNET-Go
      message: "New species: {{ trigger.event.data.common_name }}"
```

## Services

Three read-only actions that return data, so use `response_variable`.
`config_entry_id` is needed only with several servers. Dates are
`YYYY-MM-DD`.

### `birdnet_go.get_detections`

Newest first. Fields: `limit` (1 to 100, default 20), `offset`, `species`
(common or scientific name), `source` (key or name; not in guest mode),
`start_date` and `end_date` (give both or neither), `min_confidence` (0 to 1).

```yaml
action: birdnet_go.get_detections
data:
  source: front_yard
  limit: 1
response_variable: result
```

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
limit: 1
offset: 0
```

### `birdnet_go.get_daily_summary`

Field: `date` (default today on the server).

```yaml
action: birdnet_go.get_daily_summary
data:
  date: "2026-12-26"
response_variable: today
```

```yaml
date: "2026-12-26"
detections: 162
species_count: 8
hourly_counts: [0, 0, 0, 0, 0, 0, 18, 41, 39, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
sunrise: "07:00"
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

### `birdnet_go.get_species_summary`

Fields: `start_date` and `end_date` (both or neither; neither means all time),
`limit` (1 to 500, default 100). `species_count` and `detections` cover the
whole period, before `limit`.

```yaml
action: birdnet_go.get_species_summary
data:
  start_date: "2026-12-20"
  end_date: "2026-12-26"
  limit: 1
response_variable: week
```

```yaml
start_date: "2026-12-20"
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

### Morning report script

```yaml
alias: Bird report
sequence:
  - action: birdnet_go.get_daily_summary
    response_variable: today
  - action: persistent_notification.create
    data:
      title: Birds today
      message: >-
        {{ today.species_count }} species so far:
        {{ today.species | map(attribute='common_name') | join(', ') }}.
```
