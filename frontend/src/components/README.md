# Shared components

The visual language of the BirdNET-Go cards (docs/architecture.md §17), as
small Lit elements. Every card builds from these, so the cards read as one
system.

See them live: `npm run dev`, then open `/?view=components` (theme and width
controls at the top).

## Using them

```ts
import "../../components/bn-species-name"; // defines the element
// or everything at once:
import "../../components/index";
```

```ts
html`<bn-species-name size="hero" .species=${detection.species}></bn-species-name>`;
```

- **`hass` is optional.** The base card registers the page's `hass`, and a
  component falls back to it for the locale, clock format and signed media.
  Pass `.hass=${this.hass}` when the component should re-render on a `hass`
  change.
- **Size from outside.** Set `width`, `aspect-ratio` and margins on the
  element with ordinary CSS, or use the `--bn-*` properties listed below.
  Width classes are the card's business: put the properties inside your own
  `@container bn (...)` rules.
- **Media paths are never loaded as they are.** Components take a
  `MediaPath` from the contract and sign it themselves.
- Text never takes the accent or a status colour, nothing is truncated, and
  all motion stops under `prefers-reduced-motion`.

## Elements

### `bn-species-image`

Species photo with the bird glyph while loading, on error, and when `path`
is `null`. Square with `--bn-radius-image` corners.

| Property | Type | Default | |
|---|---|---|---|
| `path` | `MediaPath \| null` | `null` | `Species.image` |
| `alt` | string | `""` | Leave empty when the name is beside the photo |
| `loading` | `"lazy" \| "eager"` | `"lazy"` | `eager` for a hero |

CSS: `--bn-image-size` (40px), `--bn-image-ratio` (1), `--bn-image-position`.

### `bn-species-name`

Common name over the scientific name in italics. Both wrap.

| Property | Type | Default | |
|---|---|---|---|
| `species` | `{common_name, scientific_name}` | – | |
| `size` | `"hero" \| "row"` | `"row"` | Hero is 22/28 (20/26 in a narrow card) |
| `heading-level` | number | – | Makes the common name a heading |
| `hide-scientific` | boolean | `false` | |

Parts: `common`, `scientific`.

### `bn-photo-credit`

"Photo: {author}, {license}", license linked (http and https only). Hides
itself when there is nothing to credit. Wherever a photo is shown large, its
credit must be visible.

| Property | Type |
|---|---|
| `credit` | `ImageCredit \| null` |

`hasCredit(credit)` is exported for layouts that reserve space.

### `bn-confidence`

One figure. No meter and no colour coding, by design (§18.1).

| Property | Type | Default | |
|---|---|---|---|
| `value` | number 0–1 | `null` | |
| `variant` | `"text" \| "figure"` | `"text"` | "95% confidence" or "95%" |

### `bn-relative-time`

"2 minutes ago", refreshed every 30 s, absolute time in `title`.

| Property | Type | Default | |
|---|---|---|---|
| `datetime` | ISO string | `null` | |
| `format` | `"relative" \| "time"` | `"relative"` | `time` shows "9:35 AM" |

### `bn-badge`

Icon and word on the accent wash.

| Property | Type | Default | |
|---|---|---|---|
| `kind` | `"new" \| "year" \| "season"` | `"new"` | Star, calendar or leaf |
| `label` | string | by kind | "New", "New this year", "New this season" |
| `iconPath` | SVG path | by kind | |

### `bn-status`

A mark and words. The words go in the default slot, a second line in
`slot="detail"`.

| Property | Type | Default | |
|---|---|---|---|
| `tone` | `"good" \| "warn" \| "bad" \| "neutral"` | `"neutral"` | |
| `dot` | boolean | `false` | A dot instead of an icon, for dense lines |

### `bn-meter`

Track and fill for a value against a limit. `role="meter"`.

| Property | Type | Default | |
|---|---|---|---|
| `value` | number \| null | `null` | `null` draws an empty track |
| `max` | number | `100` | |
| `warn`, `bad` | number | – | From these values the fill is `--bn-warn` / `--bn-bad`, and the figure gets an icon |
| `tone` | `"accent" \| "warn" \| "bad"` | – | Overrides the thresholds |
| `label` | string | `""` | Accessible name |
| `figure` | string | – | Text at the right; or set `percent` |
| `percent` | boolean | `false` | Show the value as a whole percentage |
| `muted` | boolean | `false` | Figure in the secondary colour |
| `live` | boolean | `false` | Ease width changes over 200 ms |

CSS: `--bn-meter-height` (6px), `--bn-meter-figure-width` (so figures line
up down a column). The name beside a meter is the card's, so names can share
a grid column. `meterTone(value, warn, bad)` is exported.

### `bn-level-meter`

A microphone's live level on a `bn-meter` (§18.3).

| Property | Type | Default | |
|---|---|---|---|
| `level` | number 0–100 \| null | `null` | |
| `clipping` | boolean | `false` | Error colour and the word "Clipping" |
| `unavailable` | boolean | `false` | Empty track and "Level unavailable" |
| `compact` | boolean | `false` | Track only |
| `label` | string | "Sound level" | |

### `bn-stat-tile`

One number over its label. Compact from 10,000 ("12.9K"); `null` is "–".

| Property | Type | Default | |
|---|---|---|---|
| `value` | number \| null | `null` | |
| `text` | string | – | Replaces the formatted value |
| `label` | string | `""` | Wraps |
| `interactive` | boolean | `false` | Renders a button; listen for `click` |

Slots: `icon` (beside the value), default (under the label, e.g. a
sparkline). Parts: `value`, `label`. `formatStat(value, locale)` is exported.

### `bn-segmented`

Two- or three-way toggle; a radio group with one tab stop.

| Property | Type | |
|---|---|---|
| `options` | `{value, label, ariaLabel?}[]` | |
| `value` | string | |
| `label` | string | Accessible name of the group |
| `disabled` | boolean | |

Event: `value-changed`, `detail.value`.

### `bn-tooltip`

The one tooltip, for hover and keyboard focus. Drawn in the top layer, so a
card's `overflow: hidden` does not clip it.

```ts
html`<button aria-label=${text}>…<bn-tooltip .text=${text}></bn-tooltip></button>`;
```

| Property | Type | Default | |
|---|---|---|---|
| `text` | string | `""` | Or slotted content |
| `anchor` | Element | parent element | |
| `placement` | `"top" \| "bottom"` | `"top"` | Flips when there is no room |
| `manual` | boolean | `false` | No listeners; call `show(target, text?)` and `hide()` |

It is hidden from assistive tech. Put the same text in the anchor's
`aria-label`: a tooltip is never the only way to read a value (§17.4).

### `bn-state`

Empty, error and notice blocks (§17.6) for a card's data area or a part of
it. The single action goes in the default slot.

| Property | Type | Default | |
|---|---|---|---|
| `kind` | `"empty" \| "error" \| "notice"` | `"empty"` | |
| `heading` | string | `""` | What is missing, or what went wrong |
| `message` | string | `""` | What will fill it, or the fix |
| `compact` | boolean | `false` | `empty` without the drawing |

Whole-card loading, offline and error states come from `BirdnetGoBaseCard`;
use `bn-state` for a card's own empty state and for parts that fail alone.

### `bn-day-ribbon`

24 heat cells, midnight at the left, more detections is more ink.

| Property | Type | Default | |
|---|---|---|---|
| `counts` | `number[] \| null` | `null` | `hourly_counts` |
| `max` | number | own maximum | Share one maximum to compare rows (§18.4) |
| `sun` | `SunTimes \| null` | `null` | Sunrise and sunset ticks |
| `hour-labels` | boolean | `false` | 0, 6, 12, 18 in the user's clock format |
| `name` | string | `""` | Prefix for tooltips and the summary |
| `interactive` | boolean | `false` | See below |

Static (default): one image with a spoken summary and mouse tooltips, safe
inside a row that is itself a button. `interactive`: one tab stop, arrow
keys between cells, focus tooltips and a visually hidden table.

CSS: `--bn-ribbon-height` (12px).

### `bn-spectrogram-player`

The spectrogram is the player: a full-width band with a play button, a
playhead and the time. Only one player plays at a time on the page.

| Property | Type | Default | |
|---|---|---|---|
| `spectrogram` | `MediaPath \| null` | `null` | |
| `audio` | `MediaPath \| null` | `null` | `null`: a plain image |
| `label` | string | "Recording" | Accessible name |
| `disabled` | boolean | `false` | No playback (server offline) |
| `preload` | `"metadata" \| "none"` | `"metadata"` | `none` for long lists |

| Given | Renders |
|---|---|
| spectrogram and audio | The band, `role="slider"`: press or Space/Enter to play and pause, press while playing to seek, Left/Right ±1 s, Home/End |
| spectrogram only | A plain image |
| audio only (or the spectrogram is missing) | A slim play bar with a progress rail |
| neither, or both 404 | Nothing; the element hides itself |
| 503 while BirdNET-Go saves the clip | A neutral track, "Recording is still being saved"; loads by itself |

Methods: `play()`, `pause()`, `toggle()`, `seek(seconds)`. Getters:
`isPlaying`, `hasStarted`, `playerState`. Events: `bn-playback`
(`detail.state`: `playing`, `paused`, `ended`; bubbles) and
`bn-player-state` (`loading`, `ready`, `pending`, `missing`, `error`), also
reflected as the `state` attribute.

CSS: `--bn-player-height` (`clamp(72px, 22cqw, 140px)`), `--bn-player-inset`
(16px; where the button and time sit from the edges). To run the band edge
to edge in a card, give it `class="bn-bleed"`.

## Helpers

| Export | From | |
|---|---|---|
| `BnElement`, `componentStyles` | `base.ts` | Start a new component from these |
| `icon(path, label?)`, `mdi*` | `icons.ts` | Inline icons |
| `birdGlyph()`, `quietBirdArt()` | `art.ts` | The placeholder glyph and the empty-state drawing |
| `detectionCount`, `formatHourRange`, `formatClock` | `text.ts` | "22 detections", "7 to 8 AM", "0:04" |
| `claimPlayback`, `releasePlayback` | `playback.ts` | The one-clip-at-a-time rule, for other audio |

Strings live in `localize/languages/en/components.json` under `component.*`.
