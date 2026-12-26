/**
 * `birdnet-go-sources-card`: one tile per microphone, with what it last
 * heard and its live level, or one row per microphone when `compact`
 * (architecture.md §16.3, §18.3).
 *
 * Pressing a tile opens the more-info dialog of that source's last species
 * sensor; pressing the species opens the species dialog. In guest mode the
 * server names no sources, so the card says so instead.
 */
import { html, nothing, type TemplateResult } from "lit";
import "../../components/bn-confidence";
import "../../components/bn-level-meter";
import "../../components/bn-relative-time";
import "../../components/bn-species-image";
import "../../components/bn-species-name";
import "../../components/bn-state";
import "../../components/bn-status";
import type { StoreOptions } from "../../data/store";
import type {
  Detection,
  Snapshot,
  SourcesCardConfig,
  SourceState,
} from "../../types/contract";
import type { LovelaceCardEditor } from "../../types/ha";
import { findEntity, navigate, showMoreInfo } from "../../util/dom";
import { formatCount, formatPercent } from "../../util/format";
import { BirdnetGoBaseCard, CardConfigError, INTEGRATION_PATH } from "../base-card";
import { showSpeciesDialog } from "../species/dialog";
import { sourceStatus } from "./status";
import { sourcesStyles } from "./styles";

export const SOURCES_DEFAULTS = {
  compact: false,
  show_levels: true,
  show_pending: true,
} as const;

interface Level {
  level: number | null;
  clipping: boolean;
  unavailable: boolean;
}

export class BirdnetGoSourcesCard extends BirdnetGoBaseCard<SourcesCardConfig> {
  protected readonly cardKey = "sources";

  static override styles = [...BirdnetGoBaseCard.styles, sourcesStyles];

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./sources-editor");
    return document.createElement("birdnet-go-sources-card-editor") as LovelaceCardEditor;
  }

  static getStubConfig(): SourcesCardConfig {
    return { type: "custom:birdnet-go-sources-card" };
  }

  // ---- Config -------------------------------------------------------------

  protected override defaults(): Partial<SourcesCardConfig> {
    return { ...SOURCES_DEFAULTS };
  }

  protected override validateConfig(config: SourcesCardConfig): void {
    const { sources } = config;
    if (
      sources != null &&
      !(Array.isArray(sources) && sources.every((key) => typeof key === "string"))
    ) {
      throw new CardConfigError("sources must be a list of source keys, for example [front_yard]");
    }
    for (const key of ["compact", "show_levels", "show_pending"] as const) {
      if (typeof config[key] !== "boolean") {
        throw new CardConfigError(`${key} must be true or false`);
      }
    }
  }

  protected override storeOptions(): StoreOptions {
    return {
      levels: this.config?.show_levels ?? true,
      pending: this.config?.show_pending ?? true,
    };
  }

  override getCardSize(): number {
    const count = this.config?.sources?.length || this.snapshot?.sources.length || 2;
    return this.config?.compact ? 1 + count : 1 + Math.ceil(count / 2) * 4;
  }

  // ---- Data ---------------------------------------------------------------

  /** The configured sources in the configured order; all, by name, without one. */
  private shown(snapshot: Snapshot): SourceState[] {
    const keys = this.config?.sources;
    if (!keys?.length) return snapshot.sources;
    return [...new Set(keys)].flatMap((key) => snapshot.sources.find((s) => s.key === key) ?? []);
  }

  protected override isEmpty(snapshot: Snapshot): boolean {
    // Guest mode has no sources by design; its content is the explanation.
    return snapshot.entry.access_mode !== "guest" && this.shown(snapshot).length === 0;
  }

  /** `null` when the meter is not shown at all. */
  private levelOf(source: SourceState, snapshot: Snapshot): Level | null {
    const connected = snapshot.server.audio_stream_connected;
    if (!this.config?.show_levels || connected === null) return null;
    const live = this.storeState?.levels[source.key];
    const level = live?.level ?? source.level;
    const unavailable = !connected || this.isStale || level === null;
    return {
      level: unavailable ? null : level,
      clipping: !unavailable && (live?.clipping ?? source.clipping ?? false),
      unavailable,
    };
  }

  /** Common names BirdNET-Go is still deciding on for this source. */
  private hearing(source: SourceState): string {
    if (!this.config?.show_pending || this.isStale) return "";
    const names = (this.storeState?.pending ?? [])
      .filter((p) => p.source?.key === source.key && p.status !== "rejected")
      .map((p) => p.species.common_name);
    return [...new Set(names)].join(", ");
  }

  // ---- Actions ------------------------------------------------------------

  private openSpecies(detection: Detection): void {
    showSpeciesDialog(this, {
      entryId: this.snapshot?.entry.entry_id ?? this.config?.entry_id,
      scientificName: detection.species.scientific_name,
    });
  }

  // ---- Rendering ------------------------------------------------------------

  protected renderContent(snapshot: Snapshot): TemplateResult {
    if (this.isGuest) return this.renderGuest();
    const sources = this.shown(snapshot);
    if (this.config?.compact) {
      return html`<ul class="rows" data-levels=${this.levelsShown(snapshot) ? "on" : "off"}>
        ${sources.map((s) => this.renderRow(s, snapshot))}
      </ul>`;
    }
    return html`<ul class="tiles" data-count=${sources.length}>
      ${sources.map((s) => this.renderTile(s, snapshot))}
    </ul>`;
  }

  private levelsShown(snapshot: Snapshot): boolean {
    return Boolean(this.config?.show_levels) && snapshot.server.audio_stream_connected !== null;
  }

  private renderName(source: SourceState): TemplateResult {
    const entity = this.hass && findEntity(this.hass, source.device_id, "last_species");
    return html`<h3 class="name">
      ${entity
        ? html`<button class="open" type="button" @click=${() => showMoreInfo(this, entity)}>
            ${source.name}
          </button>`
        : source.name}
    </h3>`;
  }

  private renderSpecies(detection: Detection, compact: boolean): TemplateResult {
    const { species, confidence } = detection;
    const label = this.localize("card.sources.open_species", {
      name: species.common_name,
      confidence: formatPercent(confidence, this.hass?.locale),
    });
    return html`<button
      class="species"
      type="button"
      aria-label=${label}
      @click=${() => this.openSpecies(detection)}
    >
      <bn-species-image .hass=${this.hass} .path=${species.image}></bn-species-image>
      <bn-species-name .species=${species} ?hide-scientific=${compact}></bn-species-name>
      ${compact
        ? nothing
        : html`<bn-confidence variant="figure" .hass=${this.hass} .value=${confidence}></bn-confidence>`}
    </button>`;
  }

  private renderTile(source: SourceState, snapshot: Snapshot): TemplateResult {
    const status = sourceStatus(source, this.hass);
    const level = this.levelOf(source, snapshot);
    const hearing = this.hearing(source);
    const today = source.detections_today;
    return html`<li class="tile" data-source=${source.key}>
      <div>
        ${this.renderName(source)}
        <bn-status dot tone=${status.tone}>
          ${status.text}
          ${status.detail ? html`<span slot="detail">${status.detail}</span>` : nothing}
        </bn-status>
      </div>
      ${source.last_detection ? this.renderSpecies(source.last_detection, false) : nothing}
      <div class="foot">
        ${hearing
          ? html`<div class="hearing">
              ${this.localize("card.sources.hearing", { names: hearing })}
            </div>`
          : nothing}
        ${level
          ? html`<div class="level">
              <span class="level-cap" aria-hidden="true">${this.localize("card.sources.level_caption")}</span>
              <bn-level-meter
                .hass=${this.hass}
                .level=${level.level}
                .clipping=${level.clipping}
                .unavailable=${level.unavailable}
                .label=${this.localize("card.sources.level_label", { name: source.name })}
                title=${this.localize("card.sources.level_hint")}
              ></bn-level-meter>
            </div>`
          : nothing}
        ${today === null
          ? nothing
          : html`<div class="today">
              ${this.localize(`card.sources.today_${today === 1 ? "one" : "other"}`, {
                count: formatCount(today, this.hass?.locale),
              })}
            </div>`}
      </div>
    </li>`;
  }

  private renderRow(source: SourceState, snapshot: Snapshot): TemplateResult {
    const last = source.last_detection;
    const level = this.levelOf(source, snapshot);
    const hearing = this.hearing(source);
    const status = sourceStatus(source, this.hass);
    const tone = !source.present ? "warn" : source.active ? "good" : "neutral";
    return html`<li class="row" data-source=${source.key} data-levels=${level ? "on" : "off"}>
      ${this.renderName(source)}
      <div class="what">
        ${last ? this.renderSpecies(last, true) : nothing}
        ${hearing
          ? html`<div class="hearing">
              ${this.localize("card.sources.hearing", { names: hearing })}
            </div>`
          : nothing}
      </div>
      <bn-status class="when" dot tone=${tone}>
        ${!source.present || !last
          ? status.text
          : html`<bn-relative-time .hass=${this.hass} .datetime=${last.detected_at}></bn-relative-time>`}
        ${status.detail ? html`<span slot="detail">${status.detail}</span>` : nothing}
      </bn-status>
      ${level ? this.renderMiniMeter(source, level) : nothing}
    </li>`;
  }

  /** The track alone, with the words a status colour must not replace. */
  private renderMiniMeter(source: SourceState, level: Level): TemplateResult {
    return html`<div class="meter">
      <bn-level-meter
        compact
        .hass=${this.hass}
        .level=${level.level}
        .clipping=${level.clipping}
        .unavailable=${level.unavailable}
        .label=${this.localize("card.sources.level_label", { name: source.name })}
      ></bn-level-meter>
      ${level.clipping
        ? html`<bn-status class="meter-note" tone="bad">
            ${this.localize("component.level.clipping")}
          </bn-status>`
        : level.unavailable
          ? html`<span class="meter-note muted">
              ${this.localize("component.level.unavailable")}
            </span>`
          : nothing}
    </div>`;
  }

  private renderGuest(): TemplateResult {
    return html`<bn-state
      kind="notice"
      .hass=${this.hass}
      heading=${this.localize("card.sources.guest_heading")}
      message=${this.localize("card.sources.guest_message")}
    >
      ${this.hass?.user?.is_admin
        ? html`<a
            class="bn-button"
            href=${INTEGRATION_PATH}
            @click=${(ev: Event) => {
              ev.preventDefault();
              navigate(INTEGRATION_PATH);
            }}
            >${this.localize("error.action_open_integration")}</a
          >`
        : nothing}
    </bn-state>`;
  }

  protected override renderEmpty(snapshot: Snapshot): TemplateResult {
    const key = snapshot.sources.length ? "none_selected" : "empty";
    return html`<bn-state
      kind="empty"
      .hass=${this.hass}
      heading=${this.localize(`card.sources.${key}_heading`)}
      message=${this.localize(`card.sources.${key}_message`)}
    ></bn-state>`;
  }

  protected override renderSkeleton(): TemplateResult {
    const line = html`<div class="sk-line">
      <div class="bn-block sk-thumb"></div>
      <div class="bn-block"></div>
    </div>`;
    if (this.config?.compact) return html`${line}${line}`;
    const tile = html`<li class="tile">
      <div class="bn-block short"></div>
      <div class="bn-block medium"></div>
      ${line}
      <div class="bn-block sk-meter"></div>
    </li>`;
    return html`<ul class="tiles" data-count="2">
      ${tile}${tile}
    </ul>`;
  }
}
