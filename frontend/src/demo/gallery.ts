/**
 * The component gallery of the demo page (`?view=components`): every shared
 * component of `src/components/` with fixture data, so card authors can see
 * what exists and how it behaves in both themes and at any width.
 */
import { html, render, type TemplateResult } from "lit";
import "../components/index";
import { icon, mdiStar } from "../components/icons";
import type { HomeAssistant } from "../types/ha";
import { buildSnapshot, SUN } from "./fixtures";

function section(name: string, note: string, body: TemplateResult): TemplateResult {
  return html`<section class="specimen">
    <header><code>${name}</code><span>${note}</span></header>
    <div class="stage">${body}</div>
  </section>`;
}

export function mountGallery(root: HTMLElement, hass: HomeAssistant): void {
  const snapshot = buildSnapshot();
  const latest = snapshot.latest;
  const second = snapshot.recent[1];
  const stats = snapshot.species_today;
  if (!latest || !second) return;
  const crow = latest.species;

  render(
    html`
      ${section(
        "bn-spectrogram-player",
        "The spectrogram is the player. Press it, or focus it and press Space.",
        html`<bn-spectrogram-player
          .hass=${hass}
          .spectrogram=${latest.media.spectrogram}
          .audio=${latest.media.audio}
          label="Recording of American Crow"
        ></bn-spectrogram-player>`,
      )}
      ${section(
        "bn-spectrogram-player",
        "Audio only, and the note shown while BirdNET-Go is still saving a clip.",
        html`<bn-spectrogram-player class="padded" .hass=${hass} .audio=${second.media.audio}></bn-spectrogram-player>
          <bn-spectrogram-player
            id="pending-player"
            .hass=${hass}
            .spectrogram=${second.media.spectrogram}
          ></bn-spectrogram-player>`,
      )}
      ${section(
        "bn-species-image, bn-species-name, bn-photo-credit",
        "A guide plate, the field-guide name and the credit. The glyph stands in for a missing photo.",
        html`<div class="row top">
            <bn-species-image style="--bn-image-size: 96px" .hass=${hass} .path=${crow.image}></bn-species-image>
            <div class="grow">
              <bn-species-name size="hero" .species=${crow}></bn-species-name>
              <bn-photo-credit style="margin-top: 8px" .hass=${hass} .credit=${crow.image_credit}></bn-photo-credit>
            </div>
          </div>
          <div class="row">
            <bn-species-image .hass=${hass} .path=${second.species.image}></bn-species-image>
            <bn-species-name class="grow" .species=${second.species}></bn-species-name>
            <bn-species-image .hass=${hass} .path=${null}></bn-species-image>
            <bn-species-name class="grow" .species=${stats[7]?.species ?? crow}></bn-species-name>
          </div>`,
      )}
      ${section(
        "bn-badge, bn-confidence, bn-relative-time",
        "Small facts. The badge always carries a word; confidence is one figure, never a meter.",
        html`<div class="row wrap">
            <bn-badge kind="new" .hass=${hass}></bn-badge>
            <bn-badge kind="year" .hass=${hass}></bn-badge>
            <bn-badge kind="season" .hass=${hass}></bn-badge>
          </div>
          <div class="row wrap body">
            <bn-confidence .hass=${hass} .value=${0.95}></bn-confidence>
            <bn-confidence variant="figure" .hass=${hass} .value=${0.87}></bn-confidence>
            <bn-relative-time .hass=${hass} .datetime=${latest.detected_at}></bn-relative-time>
            <bn-relative-time format="time" .hass=${hass} .datetime=${latest.detected_at}></bn-relative-time>
          </div>`,
      )}
      ${section(
        "bn-day-ribbon",
        "24 hours, midnight at the left. Hover a cell, or focus the second ribbon and use the arrow keys.",
        html`<div class="row">
            <span class="cap">Row size</span>
            <bn-day-ribbon class="grow" .hass=${hass} .counts=${stats[0]?.hourly_counts ?? null} name="American Crow"></bn-day-ribbon>
          </div>
          <bn-day-ribbon
            interactive
            hour-labels
            style="--bn-ribbon-height: 20px"
            .hass=${hass}
            .counts=${snapshot.activity.hourly_today}
            .sun=${SUN(snapshot.summary.date)}
          ></bn-day-ribbon>`,
      )}
      ${section(
        "bn-meter, bn-level-meter",
        "A ratio against a limit. Status colours come with an icon; live levels ease.",
        html`<div class="meters">
            <span>CPU</span><bn-meter percent label="CPU" warn="75" bad="90" .hass=${hass} .value=${12}></bn-meter>
            <span>Memory</span><bn-meter percent label="Memory" warn="75" bad="90" .hass=${hass} .value=${36}></bn-meter>
            <span>Disk</span><bn-meter percent label="Disk" warn="75" bad="90" .hass=${hass} .value=${80}></bn-meter>
            <span>Disk</span><bn-meter percent label="Disk" warn="75" bad="90" .hass=${hass} .value=${94}></bn-meter>
            <span>Level</span><bn-level-meter .hass=${hass} .level=${34}></bn-level-meter>
            <span>Level</span><bn-level-meter clipping .hass=${hass} .level=${97}></bn-level-meter>
            <span>Level</span><bn-level-meter unavailable .hass=${hass}></bn-level-meter>
          </div>`,
      )}
      ${section(
        "bn-status",
        "A mark and words. The words carry the meaning on their own.",
        html`<div class="stack">
          <bn-status tone="good">Online</bn-status>
          <bn-status tone="warn">Online, live updates reconnecting<span slot="detail">New detections may arrive late</span></bn-status>
          <bn-status tone="bad">Offline<span slot="detail">Last seen 12 minutes ago</span></bn-status>
          <bn-status dot tone="good">Heard 2 minutes ago</bn-status>
          <bn-status dot tone="neutral">Quiet for 3 hours</bn-status>
        </div>`,
      )}
      ${section(
        "bn-stat-tile",
        "One number over its label. Compact from 10,000; an en dash when unknown.",
        html`<div class="tiles">
          <bn-stat-tile .hass=${hass} .value=${162} label="Detections today"></bn-stat-tile>
          <bn-stat-tile .hass=${hass} .value=${1} label="New species today"
            ><span slot="icon">${icon(mdiStar)}</span></bn-stat-tile
          >
          <bn-stat-tile .hass=${hass} .value=${20478} label="Detections all time"></bn-stat-tile>
          <bn-stat-tile .hass=${hass} .value=${null} label="Species this week"></bn-stat-tile>
        </div>`,
      )}
      ${section(
        "bn-segmented, bn-tooltip",
        "The period and view toggle, and the one tooltip (hover or focus the button).",
        html`<div class="row wrap">
          <bn-segmented
            label="Period"
            value="today"
            .options=${[
              { value: "today", label: "Today" },
              { value: "week", label: "Week" },
              { value: "all", label: "All time" },
            ]}
          ></bn-segmented>
          <button class="plain" aria-label="Tuesday 22 December: 199 detections">
            Tuesday<bn-tooltip text="Tuesday 22 December: 199 detections"></bn-tooltip>
          </button>
        </div>`,
      )}
      ${section(
        "bn-state",
        "Empty, error and notice. One sentence for the cause, one action.",
        html`<bn-state
            kind="empty"
            heading="No detections yet"
            message="BirdNET-Go is listening. The first bird it hears appears here."
          ></bn-state>
          <bn-state kind="error" heading="Could not load this period."><button class="plain">Try again</button></bn-state>
          <bn-state
            kind="notice"
            heading="Sources are hidden with guest access."
            message="Add the BirdNET-Go password to see each microphone."
          ></bn-state>`,
      )}
    `,
    root,
  );

  // Show the "still saving" state without a server that answers 503: once
  // the stand-in image has loaded, report it as pending instead.
  const pending = root.querySelector<HTMLElement & { updateComplete: Promise<unknown> }>("#pending-player");
  void pending?.updateComplete.then(() => {
    const img = pending.shadowRoot?.querySelector("img");
    const mark = () =>
      img?.dispatchEvent(new CustomEvent("bn-media-state", { detail: { state: "pending", path: null } }));
    img?.addEventListener("load", () => setTimeout(mark, 0));
    mark();
  });
}
