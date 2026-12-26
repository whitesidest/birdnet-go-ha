# Card reference

The cards are loaded automatically (see the **Register the dashboard cards**
option). Add them from the card picker and use the visual editor, or write YAML.
For a whole dashboard in one line, see
[The dashboard](../README.md#the-dashboard).

## Common options

| Option | Default | |
|---|---|---|
| `type` | required | `custom:birdnet-go-<name>-card` |
| `entry_id` | the only server | Which server; set it when you have several |
| `title` | per card | `""` hides the heading |

A wrong value (bad type or out of range) shows a readable error on the card.

## Latest detection

![Detection card](images/detection.png)

```yaml
type: custom:birdnet-go-detection-card
recent_count: 6
```

| Option | Default | |
|---|---|---|
| `source` | all | A source key such as `front_yard`; ignored in guest mode |
| `show_spectrogram` | `true` | Spectrogram band |
| `show_audio` | `true` | Playback control |
| `recent_count` | `4` | Earlier detections listed, 0 to 12 |

## Species

![Species card](images/species.png)

Tap a species for its photo, counts, history and recordings.

![Species dialog](images/species-dialog.png)

```yaml
type: custom:birdnet-go-species-card
period: week
rows: 12
```

| Option | Default | |
|---|---|---|
| `period` | `today` | `today`, `week` or `all` |
| `show_period_toggle` | `true` | Let viewers switch period |
| `sort` | `count` | `count`, `recent`, `name` or `confidence` |
| `rows` | `8` | Rows before "Show all", 0 to 50; `0` shows all |
| `show_heat_strip` | `true` | Hour-of-day strip |
| `show_images` | `true` | Species photos |

## Sources

![Sources card](images/sources.png)

Not available in guest mode, where source names are hidden.

```yaml
type: custom:birdnet-go-sources-card
sources: [deck, front_yard]
compact: true
```

| Option | Default | |
|---|---|---|
| `sources` | all, by name | Source keys, in display order |
| `compact` | `false` | One line per source |
| `show_levels` | `true` | Live sound level meters |
| `show_pending` | `true` | "Hearing now" line |

## Activity

![Activity card](images/activity.png)

```yaml
type: custom:birdnet-go-activity-card
view: week
days: 14
```

| Option | Default | |
|---|---|---|
| `view` | `day` | `day` or `week`, shown first |
| `show_view_toggle` | `true` | Let viewers switch view |
| `rows` | `6` | Species rows in the day view, 0 to 20; `0` shows totals only |
| `days` | `7` | Days in the week view: `7`, `14` or `30` |
| `show_sun` | `true` | Sunrise and sunset markers |

## Stats

![Stats card](images/stats.png)

```yaml
type: custom:birdnet-go-stats-card
stats: [detections_today, species_week, species_total]
```

| Option | Default | |
|---|---|---|
| `stats` | `[detections_today, species_today, new_species_today, species_total]` | Tiles in order: those four plus `detections_week` and `species_week` |
| `show_trend` | `true` | 7-day sparkline on `detections_today` |

## Server

![Server card](images/server.png)

```yaml
type: custom:birdnet-go-server-card
show_details: false
```

| Option | Default | |
|---|---|---|
| `show_resources` | `true` | CPU, memory and disk meters |
| `show_details` | `true` | Version, database and access mode |
