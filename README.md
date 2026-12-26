# BirdNET-Go for Home Assistant

[![HACS custom](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://hacs.xyz/docs/faq/custom_repositories/)
[![Release](https://img.shields.io/github/v/release/whitesidest/birdnet-go-ha?include_prereleases&sort=semver)](https://github.com/whitesidest/birdnet-go-ha/releases)
[![Tests](https://github.com/whitesidest/birdnet-go-ha/actions/workflows/tests.yml/badge.svg)](https://github.com/whitesidest/birdnet-go-ha/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/whitesidest/birdnet-go-ha/blob/main/LICENSE)

See and hear what is singing outside, right on your dashboard. This integration
connects Home Assistant to your own [BirdNET-Go](https://github.com/tphakala/birdnet-go)
server: live detections, one device per microphone, species photos,
spectrograms, playback, and six dashboard cards that build themselves.

![The BirdNET-Go dashboard in the light theme](https://raw.githubusercontent.com/whitesidest/birdnet-go-ha/main/docs/images/dashboard-light.png)

<p align="center">
  <img src="https://raw.githubusercontent.com/whitesidest/birdnet-go-ha/main/docs/images/dashboard-dark.png" width="66%" alt="The dashboard in the dark theme">
  <img src="https://raw.githubusercontent.com/whitesidest/birdnet-go-ha/main/docs/images/dashboard-phone.png" width="24%" alt="The dashboard on a phone">
</p>

*Screenshots use demo data.*

## Why not BirdNET-Go's MQTT output?

BirdNET-Go's MQTT discovery publishes every detection to one shared `birdnet`
topic and creates one sensor per source that ignores the other sources' messages
by rendering `None`. Every detection therefore updates every sensor, so all but
one microphone show `unknown`.

This integration reads BirdNET-Go's REST and live event APIs instead. Each
source is its own device, so microphones cannot overwrite each other. You also
get photos, clips and history that MQTT never carries.

## Features

- **Live push.** Detections arrive as they happen (`local_push`), with automatic
  reconnect and backfill.
- **One device per audio source**, RTSP streams and sound cards alike.
- **Six dashboard cards** with visual editors, light and dark themes, a species
  dialog with history and recordings, and a one-line dashboard.
- **Species rarity:** first ever, first this year, first this season.
- **Event and image entities** for automations and rich notifications.
- **Live sound levels and clipping** per microphone, summarised so they do not
  flood the recorder.
- **Services** that return detections and summaries to scripts.
- **Sign-in support** with a password, guest access, reauthentication, repair
  notices and downloadable diagnostics.
- **Works away from home:** media is served through Home Assistant.

## Requirements

- Home Assistant **2025.2.0** or newer.
- BirdNET-Go build **20260716** or newer (older builds raise a repair notice).

## Installation

### HACS (custom repository)

1. In HACS open **⋮ → Custom repositories**, add
   `https://github.com/whitesidest/birdnet-go-ha` with type **Integration**.
2. Open **BirdNET-Go** in HACS and choose **Download**.
3. **1.0.0b1 is a beta.** Choose it under **Need a different version?** To be
   offered later betas too, turn on the **Pre-release** switch for BirdNET-Go
   (Settings → Devices & services → HACS; the switch is disabled by default).
   Releases up to 0.2.0 have no install package and cannot be downloaded.
4. Restart Home Assistant.

### Manual

Download `birdnet_go.zip` from the
[releases page](https://github.com/whitesidest/birdnet-go-ha/releases), extract
its contents into `config/custom_components/birdnet_go/` (so that
`manifest.json` sits directly in that folder) and restart. Use the release zip,
not a copy of the source code: the zip contains the built dashboard cards.

### Removal

Delete the BirdNET-Go entry under **Settings → Devices & services**, then remove
the download in HACS (or delete the folder) and restart.

## Setup

**Settings → Devices & services → Add integration → BirdNET-Go.**

Enter the address of the BirdNET-Go web interface, for example
`http://birdnet.example:8080`. HTTPS and a base path work too
(`https://birdnet.example/birdnet`). Without a scheme, `http://` and port `8080`
are assumed. Turn off **Verify SSL certificate** only for a self-signed
certificate. You are asked for a password only if the server needs one.

### Access modes

| Mode | When | What you get |
|---|---|---|
| **Open** | BirdNET-Go has security off, or Home Assistant is in its allowed subnet | Everything |
| **Password** | Security is on and you enter the web-interface password | Everything |
| **Guest** | Security is on, the server is not in private mode, and you leave the password empty | Server-wide data only |

A server in **private mode** requires the password. Sign-in only through an
external OAuth provider is not supported.

**Guest mode limits:** BirdNET-Go hides source names from guests, so there are no
per-microphone devices, entities, sound levels or sources card. Detections have
no source, `get_detections` cannot filter by source, and a repair notice reminds
you. To get full access later, use **Reconfigure** and enter the password.

### Changing the connection

On the integration's **⋮ → Reconfigure** form you can change the address,
certificate check or password. The stored password is never filled into the
form: leave **New password** empty to keep it, type a new one to replace it, or
tick **Remove the stored password** to connect without one (that checkbox is
ignored if you also type a new password, and appears only when one is stored).
If the server stops accepting your password, Home Assistant asks you to sign in
again.

### Options

**Configure** on the integration offers:

| Option | Default | Effect |
|---|---|---|
| Sources to monitor | all | Unselected sources get no device; their detections still count in server totals. New sources are added automatically. Not shown in guest mode. |
| Minimum confidence | 0 % | Ignore weaker detections for entities, events and cards. Server-side counts are not filtered. |
| Sound level update interval | 10 s | `0` turns off the sound level and clipping entities (maximum 300). |
| Register the dashboard cards | on | Load the cards automatically. |

## The dashboard

Create a new dashboard (**Settings → Dashboards → Add dashboard → New dashboard
from scratch**), open it, choose **⋮ → Edit dashboard → ⋮ → Raw configuration
editor** and paste:

```yaml
strategy:
  type: custom:birdnet-go
```

You get one view per BirdNET-Go server, with *Now* (latest detection and stats),
*Today* (species and activity) and *Station* (microphones and server) sections.
Reload the browser once after installing so the cards load.

Or add it as one view in a dashboard you already have:

```yaml
views:
  - strategy:
      type: custom:birdnet-go
      hide: [server]
      cards:
        species:
          rows: 12
```

| Option | Default | |
|---|---|---|
| `entry_id` | dashboard: every server; view: the first loaded one | Which server |
| `title` | the integration's title | View title |
| `icon` | `mdi:bird` | View icon |
| `hide` | `[]` | Cards to leave out: `detection`, `stats`, `species`, `activity`, `sources`, `server` |
| `cards` | `{}` | Options per card key, as in the card reference |

Prefer to arrange it yourself? Copy
[examples/dashboard.yaml](https://github.com/whitesidest/birdnet-go-ha/blob/main/examples/dashboard.yaml).

### The cards

All six appear in the card picker and have a visual editor. See the
**[card reference](https://github.com/whitesidest/birdnet-go-ha/blob/main/docs/cards.md)**
for every option and screenshot.

| Card | Shows |
|---|---|
| `custom:birdnet-go-detection-card` | Latest bird with photo, spectrogram, playback and earlier detections |
| `custom:birdnet-go-species-card` | Species ranked for today, the week or all time |
| `custom:birdnet-go-sources-card` | Each microphone with its last bird and live level |
| `custom:birdnet-go-activity-card` | Detections by hour and species, or day by day |
| `custom:birdnet-go-stats-card` | Headline numbers |
| `custom:birdnet-go-server-card` | Server health, streams and resources |

![The species detail dialog with history and recordings](https://raw.githubusercontent.com/whitesidest/birdnet-go-ha/main/docs/images/species-dialog.png)

## Automations

The quickest start is the **new species notification** blueprint, with the bird's
photo:

[![Import the blueprint](https://my.home-assistant.io/badges/blueprint_import.svg)](https://my.home-assistant.io/redirect/blueprint_import/?blueprint_url=https%3A%2F%2Fgithub.com%2Fwhitesidest%2Fbirdnet-go-ha%2Fblob%2Fmain%2Fblueprints%2Fautomation%2Fbirdnet_go%2Fnew_species_notification.yaml)

Or write your own with the event entities:

```yaml
alias: Announce a first-ever species
triggers:
  - trigger: state
    entity_id: event.birdnet_go_detection
    not_from: unavailable
    not_to: unavailable
conditions:
  - condition: state
    entity_id: event.birdnet_go_detection
    attribute: event_type
    state: new_species
actions:
  - action: persistent_notification.create
    data:
      title: New species
      message: >-
        {{ trigger.to_state.attributes.common_name }} heard on
        {{ trigger.to_state.attributes.source }}.
```

The **[automation reference](https://github.com/whitesidest/birdnet-go-ha/blob/main/docs/automations.md)**
covers the four event types, the bus events, the three services with example
responses, and more examples.

## Entities

One device for the server and one per microphone, with sensors, binary sensors,
event entities and images. Highlights (ids assume the first server, titled
`BirdNET-Go`):

| Entity | |
|---|---|
| `sensor.birdnet_go_last_detection` | Latest bird across all sources |
| `sensor.birdnet_go_species_today` | Distinct species today |
| `sensor.deck_last_species` | Latest bird on the *Deck* microphone |
| `event.birdnet_go_detection` | Fires on every detection |
| `image.birdnet_go_last_detection` | Photo of the latest bird |

See the **[entity reference](https://github.com/whitesidest/birdnet-go-ha/blob/main/docs/entities.md)**
for the full list and attributes.

## Troubleshooting

Common fixes (cards not loading, Cast, sign-in, diagnostics, logs) are in
**[troubleshooting](https://github.com/whitesidest/birdnet-go-ha/blob/main/docs/troubleshooting.md)**.

## Upgrading from 0.2.x

**Breaking changes.** Back up first; downgrading after the migration is not
supported.

| Change | What to do |
|---|---|
| The **API token is gone**, replaced by password sign-in. The stored token is deleted. | If your server needs a password, enter it when Home Assistant asks, or use Reconfigure. |
| `sensor.*_uptime` is removed, replaced by the timestamp sensor `sensor.birdnet_go_started`. | Update dashboards, automations and templates. |
| `thumbnail_url`, `spectrogram_url` and `clip_url` attributes (LAN-only) are removed. | Use the image entities or the cards. |
| Other attributes trimmed; `timestamp` on detection sensors is now `detected_at`. | See the [changelog](https://github.com/whitesidest/birdnet-go-ha/blob/main/CHANGELOG.md). |
| Minimum Home Assistant is **2025.2.0**. | Update Home Assistant first. |

Your other entity ids, and the `birdnet_go_detection` and
`birdnet_go_new_species` bus events, keep working. If you still have BirdNET-Go's
MQTT discovery on, turn it off and clear the retained
`homeassistant/sensor/BirdNET-Go/...` topics.

## Privacy

- The integration talks only to your BirdNET-Go server. There is no telemetry
  and no cloud service.
- Your browser never contacts BirdNET-Go: photos, spectrograms and clips go
  through Home Assistant, over authenticated requests or signed URLs that expire
  after 24 hours.
- Data leaves your network only if you make it: clicking an eBird or photo
  licence link, or sending notifications through your phone's push service.
  BirdNET-Go itself may fetch photos online, depending on its own settings.

## Contributing and license

Bug reports, ideas and pull requests are welcome: see
[CONTRIBUTING.md](https://github.com/whitesidest/birdnet-go-ha/blob/main/CONTRIBUTING.md).
Release history is in the
[changelog](https://github.com/whitesidest/birdnet-go-ha/blob/main/CHANGELOG.md).
[MIT licensed](https://github.com/whitesidest/birdnet-go-ha/blob/main/LICENSE).
