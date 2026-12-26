/**
 * `birdnet-go-detection-card`: the newest detection, large, with its
 * recording (architecture.md §16.1, §18.1).
 *
 * The species name is the heading, so the card has no title by default. The
 * spectrogram band is the one loud element; everything around it is quiet.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import "../../components/bn-badge";
import "../../components/bn-confidence";
import "../../components/bn-photo-credit";
import "../../components/bn-relative-time";
import "../../components/bn-species-image";
import "../../components/bn-species-name";
import "../../components/bn-spectrogram-player";
import "../../components/bn-state";
import { prefersReducedMotion } from "../../components/base";
import type { PlaybackState } from "../../components/bn-spectrogram-player";
import { icon, mdiMicrophone } from "../../components/icons";
import type { Detection, DetectionCardConfig, Snapshot, SourceKey } from "../../types/contract";
import type { LovelaceCardEditor } from "../../types/ha";
import { BirdnetGoBaseCard, CardConfigError } from "../base-card";
import { showSpeciesDialog } from "../species/dialog";

/** A pinned or half-heard detection goes back to the latest after this long. */
export const PIN_TIMEOUT_MS = 120_000;
export const RECENT_COUNT_MAX = 12;

export const DETECTION_DEFAULTS = {
  show_spectrogram: true,
  show_audio: true,
  recent_count: 4,
} as const;

export class BirdnetGoDetectionCard extends BirdnetGoBaseCard<DetectionCardConfig> {
  protected readonly cardKey = "detection";

  static override styles = [
    ...BirdnetGoBaseCard.styles,
    css`
      .detection {
        display: flex;
        flex-direction: column;
        gap: var(--bn-gap);
        min-width: 0;
      }

      /* ---- Hero ---------------------------------------------------------- */
      .hero {
        display: grid;
        grid-template-columns: 144px minmax(0, 1fr);
        gap: 20px;
      }
      .photo {
        display: block;
        align-self: start;
        width: 144px;
        padding: 0;
        border: none;
        border-radius: var(--bn-radius-image);
        background: none;
        cursor: pointer;
      }
      .photo bn-species-image {
        width: 100%;
      }
      .identity {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }
      .heading {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 6px 12px;
      }
      .heading bn-species-name {
        flex: 1 1 9ch;
      }
      .flags {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        min-height: 28px;
      }
      .back {
        position: relative;
        min-height: 28px;
        padding: 0 8px;
        margin-inline: -8px;
      }
      /* 28 px tall beside the badge; the target is 44 px (§17.4 rule 7). */
      .back::before {
        content: "";
        position: absolute;
        inset: -8px 0;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 20px;
        margin: 0;
        margin-top: auto;
        padding-top: 12px;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }
      .meta bn-confidence {
        color: var(--bn-text);
      }
      .source {
        display: inline-flex;
        align-items: flex-start;
        gap: 4px;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .source .bn-icon {
        margin-top: 2px;
        --mdc-icon-size: 16px;
      }
      .credit-hero {
        margin-top: 4px;
      }
      .credit-below {
        display: none;
        margin-top: -6px;
      }

      /* ---- Earlier detections -------------------------------------------- */
      .recent {
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr) auto auto auto;
        column-gap: 16px;
        margin: -6px -8px;
        padding: 0;
        list-style: none;
      }
      .recent[data-sources="none"] {
        grid-template-columns: 32px minmax(0, 1fr) auto auto;
      }
      .recent li {
        display: contents;
      }
      .row {
        display: grid;
        grid-column: 1 / -1;
        grid-template-columns: subgrid;
        align-items: center;
        min-height: 44px;
        padding: 6px 8px;
        border: none;
        border-radius: 8px;
        background: none;
        color: var(--bn-text);
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .row:hover {
        background: var(--bn-accent-wash);
      }
      .row bn-species-image {
        width: 32px;
      }
      .name {
        min-width: 0;
        font-size: 16px;
        line-height: 22px;
        overflow-wrap: anywhere;
      }
      .sub {
        display: contents;
      }
      .sep {
        display: none;
      }
      .src,
      .when {
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }
      .src {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .when {
        text-align: end;
        white-space: nowrap;
      }
      .conf {
        min-width: 4ch;
        font-size: 14px;
        line-height: 20px;
        text-align: end;
      }

      /* ---- Skeleton ------------------------------------------------------ */
      .sk-photo {
        width: 144px;
        height: auto;
        aspect-ratio: 1;
        border-radius: var(--bn-radius-image);
      }
      .sk-lines {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-top: 4px;
      }
      .sk-name {
        width: min(100%, 220px);
        height: 22px;
      }
      .sk-sci {
        width: min(80%, 160px);
        height: 14px;
      }
      .sk-meta {
        width: min(100%, 280px);
        height: 14px;
        margin-top: auto;
      }
      .sk-band {
        height: clamp(72px, 22cqw, 140px);
        margin-block: 8px;
        border-radius: 0;
      }
      .sk-row {
        display: flex;
        align-items: center;
        gap: 16px;
        height: 36px;
      }
      .sk-thumb {
        flex: none;
        width: 32px;
        height: 32px;
        border-radius: var(--bn-radius-image);
      }
      .sk-row-line {
        flex: 1;
        max-width: 60%;
      }

      /* ---- Medium: 340 to 559 px ----------------------------------------- */
      @container bn (max-width: 559px) {
        .hero {
          grid-template-columns: 96px minmax(0, 1fr);
          gap: 16px;
        }
        .photo,
        .sk-photo {
          width: 96px;
        }
        .meta {
          margin-top: 8px;
          padding-top: 0;
          gap: 2px 16px;
        }
        .credit-hero {
          display: none;
        }
        .credit-below {
          display: block;
        }
        .recent,
        .recent[data-sources="none"] {
          grid-template-columns: 32px minmax(0, 1fr) auto auto;
          column-gap: 12px;
        }
        .row bn-species-image {
          grid-row: 1 / span 2;
        }
        .name {
          grid-column: 2;
          grid-row: 1;
        }
        .row[data-source="none"] .name {
          grid-row: 1 / span 2;
        }
        .src {
          grid-column: 2;
          grid-row: 2;
          font-size: 12px;
          line-height: 16px;
        }
        .when {
          grid-column: 3;
          grid-row: 1 / span 2;
        }
        .conf {
          grid-column: 4;
          grid-row: 1 / span 2;
        }
      }

      /* ---- Narrow: below 340 px ------------------------------------------ */
      @container bn (max-width: 339px) {
        .hero {
          grid-template-columns: minmax(0, 1fr);
          gap: 12px;
        }
        .photo,
        .sk-photo {
          width: 100%;
        }
        .photo bn-species-image,
        .sk-photo {
          aspect-ratio: 16 / 9;
        }
        .meta {
          flex-direction: column;
          gap: 2px;
        }
        .recent,
        .recent[data-sources="none"] {
          grid-template-columns: 32px minmax(0, 1fr) auto;
        }
        .row {
          align-items: start;
        }
        .name,
        .row[data-source="none"] .name {
          grid-row: 1;
        }
        .sub {
          display: block;
          grid-column: 2;
          grid-row: 2;
          min-width: 0;
          color: var(--bn-text-2);
          font-size: 12px;
          line-height: 16px;
          overflow-wrap: anywhere;
        }
        .src,
        .when,
        .sep {
          display: inline;
          font-size: inherit;
          line-height: inherit;
          white-space: normal;
        }
        .conf {
          grid-column: 3;
          grid-row: 1;
          line-height: 22px;
        }
      }

      /* Browsers without subgrid: fixed columns keep the rows aligned. */
      @supports not (grid-template-columns: subgrid) {
        .row {
          grid-template-columns: 32px minmax(0, 1fr) minmax(0, 28%) 9ch 5ch;
          column-gap: 16px;
        }
        .recent[data-sources="none"] .row {
          grid-template-columns: 32px minmax(0, 1fr) 9ch 5ch;
        }
        @container bn (max-width: 559px) {
          .row,
          .recent[data-sources="none"] .row {
            grid-template-columns: 32px minmax(0, 1fr) 9ch 5ch;
            column-gap: 12px;
          }
        }
        @container bn (max-width: 339px) {
          .row,
          .recent[data-sources="none"] .row {
            grid-template-columns: 32px minmax(0, 1fr) 5ch;
          }
        }
      }
    `,
  ];

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./detection-editor");
    return document.createElement("birdnet-go-detection-card-editor") as LovelaceCardEditor;
  }

  static getStubConfig(): DetectionCardConfig {
    return { type: "custom:birdnet-go-detection-card" };
  }

  /** The detection a viewer chose from the list; shown until released. */
  @state() private pinned: Detection | null = null;

  /** The hero's clip was started and has not ended: do not swap it away. */
  private listening = false;
  /** What the hero shows. */
  private current: Detection | null = null;
  private renderedId: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  // ---- Config -------------------------------------------------------------

  protected override defaults(): Partial<DetectionCardConfig> {
    return { ...DETECTION_DEFAULTS };
  }

  protected override validateConfig(config: DetectionCardConfig): void {
    const { source, show_spectrogram, show_audio, recent_count } = config;
    if (source != null && typeof source !== "string") {
      throw new CardConfigError("source must be a source key, for example front_yard");
    }
    if (typeof show_spectrogram !== "boolean") {
      throw new CardConfigError("show_spectrogram must be true or false");
    }
    if (typeof show_audio !== "boolean") {
      throw new CardConfigError("show_audio must be true or false");
    }
    if (
      typeof recent_count !== "number" ||
      !Number.isInteger(recent_count) ||
      recent_count < 0 ||
      recent_count > RECENT_COUNT_MAX
    ) {
      throw new CardConfigError(`recent_count must be a whole number from 0 to ${RECENT_COUNT_MAX}`);
    }
  }

  /** The species name is the heading (§18.1). */
  protected override defaultTitle(): string {
    return "";
  }

  override getCardSize(): number {
    const config = this.config;
    const band = config?.show_spectrogram || config?.show_audio ? 2 : 0;
    return 3 + band + Math.ceil((config?.recent_count ?? DETECTION_DEFAULTS.recent_count) * 0.9);
  }

  // ---- Which detection ------------------------------------------------------

  /** The `source` option; ignored in guest mode, where sources are unknown. */
  private get sourceKey(): SourceKey | undefined {
    return this.isGuest ? undefined : this.config?.source || undefined;
  }

  private latestFor(snapshot: Snapshot): Detection | null {
    const key = this.sourceKey;
    if (!key) return snapshot.latest;
    return (
      snapshot.recent.find((d) => d.source?.key === key) ??
      snapshot.sources.find((s) => s.key === key)?.last_detection ??
      null
    );
  }

  /**
   * The hero: the pinned detection, else the latest. While the hero's clip
   * is being listened to, a newer detection waits in the list.
   */
  private shownFor(snapshot: Snapshot): Detection | null {
    if (this.pinned) return (this.current = this.pinned);
    const latest = this.latestFor(snapshot);
    if (this.listening && this.current && latest && latest.id !== this.current.id) {
      return this.current;
    }
    return (this.current = latest);
  }

  private recentFor(snapshot: Snapshot, shown: Detection): Detection[] {
    const key = this.sourceKey;
    const count = this.config?.recent_count ?? DETECTION_DEFAULTS.recent_count;
    if (count <= 0) return [];
    return snapshot.recent
      .filter((d) => d.id !== shown.id && (!key || d.source?.key === key))
      .slice(0, count);
  }

  protected override isEmpty(snapshot: Snapshot): boolean {
    return this.shownFor(snapshot) === null;
  }

  // ---- Pinning and listening ------------------------------------------------

  private pin(detection: Detection): void {
    this.listening = false;
    this.pinned = detection;
    this.touch();
  }

  private readonly release = (): void => {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.listening = false;
    if (this.pinned) this.pinned = null;
    else this.requestUpdate();
  };

  /** Any interaction keeps a pinned or half-heard detection for 2 more minutes. */
  private readonly touch = (): void => {
    if (!this.pinned && !this.listening) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(this.release, PIN_TIMEOUT_MS);
  };

  private readonly onPlayback = (ev: CustomEvent<{ state: PlaybackState }>): void => {
    if (ev.detail.state === "ended") {
      this.listening = false;
      if (this.pinned) this.touch();
      else this.requestUpdate();
      return;
    }
    this.listening = true;
    this.touch();
  };

  private openSpecies(detection: Detection): void {
    showSpeciesDialog(this, {
      entryId: this.snapshot?.entry.entry_id ?? this.config?.entry_id,
      scientificName: detection.species.scientific_name,
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  // ---- Rendering ----------------------------------------------------------

  protected override renderSkeleton(): TemplateResult {
    const config = this.config;
    const rows = config?.recent_count ?? DETECTION_DEFAULTS.recent_count;
    return html`
      <div class="hero">
        <div class="bn-block sk-photo"></div>
        <div class="sk-lines">
          <div class="bn-block sk-name"></div>
          <div class="bn-block sk-sci"></div>
          <div class="bn-block sk-meta"></div>
        </div>
      </div>
      ${config?.show_spectrogram || config?.show_audio
        ? html`<div class="bn-block sk-band bn-bleed"></div>`
        : nothing}
      ${Array.from(
        { length: rows },
        () =>
          html`<div class="sk-row">
            <div class="bn-block sk-thumb"></div>
            <div class="bn-block sk-row-line"></div>
          </div>`,
      )}
    `;
  }

  protected override renderEmpty(_snapshot: Snapshot): TemplateResult {
    return html`<bn-state
      kind="empty"
      .hass=${this.hass}
      .heading=${this.localize("card.detection.empty_heading")}
      .message=${this.localize("card.detection.empty_message")}
    ></bn-state>`;
  }

  protected renderContent(snapshot: Snapshot): TemplateResult | typeof nothing {
    const shown = this.shownFor(snapshot);
    const config = this.config;
    if (!shown || !config) return nothing;
    const species = shown.species;
    const spectrogram = config.show_spectrogram ? shown.media.spectrogram : null;
    const audio = config.show_audio ? shown.media.audio : null;
    const recent = this.recentFor(snapshot, shown);
    const showSources = !this.isGuest && recent.some((d) => d.source);

    return html`
      <div
        class="detection"
        @pointerdown=${this.touch}
        @keydown=${this.touch}
        @bn-playback=${this.onPlayback}
      >
        <div class="hero">
          <button
            class="photo"
            type="button"
            aria-label=${this.localize("card.detection.open_species", { name: species.common_name })}
            @click=${() => this.openSpecies(shown)}
          >
            <bn-species-image .hass=${this.hass} .path=${species.image} loading="eager"></bn-species-image>
          </button>
          <div class="identity">
            <div class="heading">
              <bn-species-name size="hero" heading-level="2" .species=${species}></bn-species-name>
              ${shown.is_new_species || this.pinned
                ? html`<div class="flags">
                    ${shown.is_new_species ? html`<bn-badge kind="new" .hass=${this.hass}></bn-badge>` : nothing}
                    ${this.pinned
                      ? html`<button class="bn-button back" type="button" @click=${this.release}>
                          ${this.localize("card.detection.back_to_latest")}
                        </button>`
                      : nothing}
                  </div>`
                : nothing}
            </div>
            <p class="meta">
              <bn-confidence .hass=${this.hass} .value=${shown.confidence}></bn-confidence>
              ${shown.source && !this.isGuest
                ? html`<span class="source">${icon(mdiMicrophone)}<span>${shown.source.name}</span></span>`
                : nothing}
              <bn-relative-time .hass=${this.hass} .datetime=${shown.detected_at}></bn-relative-time>
            </p>
            <bn-photo-credit class="credit-hero" .hass=${this.hass} .credit=${species.image_credit}></bn-photo-credit>
          </div>
        </div>
        ${spectrogram || audio
          ? html`<bn-spectrogram-player
              class="bn-bleed"
              .hass=${this.hass}
              .spectrogram=${spectrogram}
              .audio=${audio}
              .label=${this.localize("card.detection.recording_label", { name: species.common_name })}
              ?disabled=${this.isStale}
            ></bn-spectrogram-player>`
          : nothing}
        <bn-photo-credit class="credit-below" .hass=${this.hass} .credit=${species.image_credit}></bn-photo-credit>
        ${recent.length
          ? html`<ul
              class="recent"
              data-sources=${showSources ? "shown" : "none"}
              aria-label=${this.localize("card.detection.recent_label")}
            >
              ${recent.map((d) => this.renderRow(d, showSources))}
            </ul>`
          : nothing}
      </div>
    `;
  }

  private renderRow(detection: Detection, showSources: boolean): TemplateResult {
    const source = showSources ? detection.source : null;
    return html`<li>
      <button class="row" type="button" data-source=${source ? "shown" : "none"} @click=${() => this.pin(detection)}>
        <bn-species-image .hass=${this.hass} .path=${detection.species.image}></bn-species-image>
        <span class="name">${detection.species.common_name}</span>
        <span class="sub">
          ${source
            ? html`<span class="src">${source.name}</span><span class="sep">, </span>`
            : showSources
              ? html`<span class="src"></span>`
              : nothing}
          <bn-relative-time
            class="when"
            format="time"
            .hass=${this.hass}
            .datetime=${detection.detected_at}
          ></bn-relative-time>
        </span>
        <bn-confidence class="conf" variant="figure" .hass=${this.hass} .value=${detection.confidence}></bn-confidence>
      </button>
    </li>`;
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    const id = this.viewState === "loading" || this.viewState === "error" ? null : (this.current?.id ?? null);
    const previous = this.renderedId;
    this.renderedId = id;
    // The hero cross-fade when a new detection arrives (§17.4 rule 8).
    if (previous === null || id === null || previous === id || prefersReducedMotion()) return;
    for (const el of this.renderRoot.querySelectorAll<HTMLElement>(".hero, bn-spectrogram-player")) {
      el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    }
  }
}
