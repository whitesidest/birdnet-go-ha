/**
 * `birdnet-go-stats-card`: the headline numbers as a strip of stat tiles
 * (architecture.md §16.5, §18.5).
 *
 * Tiles are separated by hairlines and laid out by count and card width, so
 * a row never ends in a single stray tile. The one chart is the 7-day line
 * under "Detections today".
 */
import { css, html, nothing, svg, type TemplateResult } from "lit";
import "../../components/bn-stat-tile";
import "../../components/bn-tooltip";
import { icon, mdiStar } from "../../components/icons";
import type { DailyCount, Snapshot, StatKey, StatsCardConfig } from "../../types/contract";
import type { LovelaceCardEditor, LovelaceGridOptions } from "../../types/ha";
import { findEntity, showMoreInfo } from "../../util/dom";
import { formatCount } from "../../util/format";
import { formatIsoDate } from "../../util/time";
import { BirdnetGoBaseCard, CardConfigError } from "../base-card";

export const STAT_KEYS: readonly StatKey[] = [
  "detections_today",
  "species_today",
  "new_species_today",
  "detections_week",
  "species_week",
  "species_total",
];

export const STATS_DEFAULTS = {
  stats: ["detections_today", "species_today", "new_species_today", "species_total"] as StatKey[],
  show_trend: true,
};

function statValue(summary: Snapshot["summary"], key: StatKey): number | null {
  return key === "new_species_today" ? summary.new_species_today.length : summary[key];
}

/** A 7-day line with today's point marked. Scaled from zero. */
function sparkline(days: DailyCount[]): TemplateResult {
  const max = Math.max(1, ...days.map((d) => d.count));
  const points = days.map((d, i) => ({
    x: (i / (days.length - 1)) * 100,
    y: 100 - (Math.max(0, d.count) / max) * 100,
  }));
  const today = points[points.length - 1] as { x: number; y: number };
  return html`<span class="plot">
    ${svg`<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <polyline points=${points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")}></polyline>
    </svg>`}
    <span class="today" style="top: ${today.y.toFixed(2)}%"></span>
  </span>`;
}

export class BirdnetGoStatsCard extends BirdnetGoBaseCard<StatsCardConfig> {
  protected readonly cardKey = "stats";

  static override styles = [
    ...BirdnetGoBaseCard.styles,
    css`
      /* The strip runs to the card's edges; its outer hairlines are clipped. */
      .strip {
        margin: calc(-1 * var(--bn-gap));
        overflow: hidden;
      }
      /* Under a title or the offline notice, keep the strip's top hairline. */
      .bn-header + .bn-content .strip,
      .bn-notice + .bn-content .strip {
        margin-top: 0;
      }
      .bn-header + .bn-content .tiles,
      .bn-notice + .bn-content .tiles {
        margin-top: 0;
      }
      .tiles {
        display: grid;
        grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
        margin-top: -1px;
        margin-left: -1px;
      }
      .cell {
        min-width: 0;
        padding: var(--bn-gap);
        border-top: 1px solid var(--bn-rule);
        border-left: 1px solid var(--bn-rule);
      }
      .cell bn-stat-tile {
        height: 100%;
      }
      .tiles[data-count="1"] {
        --cols: 1;
      }
      .tiles[data-count="2"],
      .tiles[data-count="4"],
      .tiles[data-count="5"],
      .tiles[data-count="6"] {
        --cols: 2;
      }
      .tiles[data-count="3"] {
        --cols: 3;
      }
      .tiles[data-count="3"] .cell {
        padding-inline: 12px;
      }
      .tiles[data-count="5"] .cell:last-child {
        grid-column: span 2;
      }
      @container bn (min-width: 460px) {
        .tiles[data-count="4"] {
          --cols: 4;
        }
        .tiles[data-count="5"],
        .tiles[data-count="6"] {
          --cols: 3;
        }
      }
      @container bn (min-width: 660px) {
        .tiles[data-count="5"] {
          --cols: 5;
        }
        .tiles[data-count="6"] {
          --cols: 6;
        }
        .tiles[data-count="5"] .cell:last-child {
          grid-column: auto;
        }
      }

      .trend {
        display: block;
        padding: 4px 4px 4px 0;
      }
      .plot {
        display: block;
        position: relative;
        height: 28px;
      }
      .plot svg {
        display: block;
        width: 100%;
        height: 100%;
        overflow: visible;
      }
      polyline {
        fill: none;
        stroke: var(--bn-text-2);
        stroke-width: 2px;
        stroke-linejoin: round;
        stroke-linecap: round;
        vector-effect: non-scaling-stroke;
      }
      .today {
        position: absolute;
        left: 100%;
        width: 8px;
        height: 8px;
        margin: -4px 0 0 -4px;
        border-radius: 50%;
        background: var(--bn-accent);
        box-shadow: 0 0 0 2px var(--bn-surface);
      }

      .sk-tile {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .sk-tile .bn-block:first-child {
        width: 48px;
        height: 28px;
      }
      .sk-tile .bn-block:last-child {
        width: min(100%, 96px);
        height: 14px;
      }
    `,
  ];

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./stats-editor");
    return document.createElement("birdnet-go-stats-card-editor") as unknown as LovelaceCardEditor;
  }

  static getStubConfig(): StatsCardConfig {
    return { type: "custom:birdnet-go-stats-card" };
  }

  protected override defaults(): Partial<StatsCardConfig> {
    return { ...STATS_DEFAULTS };
  }

  protected override validateConfig(config: StatsCardConfig): void {
    const stats = config.stats as unknown;
    if (!Array.isArray(stats) || stats.some((k) => !STAT_KEYS.includes(k as StatKey))) {
      throw new CardConfigError(`stats must be a list of: ${STAT_KEYS.join(", ")}`);
    }
    if (typeof config.show_trend !== "boolean") {
      throw new CardConfigError("show_trend must be true or false");
    }
    // An empty selection (the editor with everything unticked) means the default.
    config.stats = stats.length ? [...new Set(stats as StatKey[])] : [...STATS_DEFAULTS.stats];
  }

  /** No title by default: the numbers and their labels say what this is. */
  protected override defaultTitle(): string {
    return "";
  }

  override getCardSize(): number {
    return 2;
  }

  override getGridOptions(): LovelaceGridOptions {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  private get keys(): StatKey[] {
    return this.config?.stats ?? STATS_DEFAULTS.stats;
  }

  protected override renderSkeleton(): TemplateResult {
    return this.renderStrip(
      this.keys.map(
        () => html`<div class="sk-tile"><div class="bn-block"></div><div class="bn-block"></div></div>`,
      ),
    );
  }

  private renderStrip(cells: TemplateResult[]): TemplateResult {
    return html`<div class="strip">
      <div class="tiles" data-count=${cells.length}>
        ${cells.map((c) => html`<div class="cell">${c}</div>`)}
      </div>
    </div>`;
  }

  protected renderContent(snapshot: Snapshot): TemplateResult {
    const trend = this.config?.show_trend && this.keys.includes("detections_today");
    const days = snapshot.activity.days;
    return html`
      ${this.renderStrip(this.keys.map((key) => this.renderTile(snapshot, key)))}
      ${trend && days.length > 1 ? this.renderTrendTable(days) : nothing}
    `;
  }

  private renderTile(snapshot: Snapshot, key: StatKey): TemplateResult {
    const { summary, entry, activity } = snapshot;
    const value = statValue(summary, key);
    const entityId = this.hass ? findEntity(this.hass, entry.device_id, key) : undefined;
    const names =
      key === "new_species_today" && summary.new_species_today.length
        ? this.localize("card.stats.new_species_list", {
            names: summary.new_species_today.map((s) => s.common_name).join(", "),
          })
        : "";
    const days = activity.days;
    return html`<bn-stat-tile
      data-stat=${key}
      .hass=${this.hass}
      .value=${value}
      .label=${this.localize(`card.stats.${key}`)}
      ?interactive=${Boolean(entityId)}
      @click=${entityId ? () => showMoreInfo(this, entityId) : nothing}
    >
      ${names
        ? html`<span slot="icon">${icon(mdiStar)}</span>
            <span class="bn-sr-only">${names}</span>
            <bn-tooltip .text=${names}></bn-tooltip>`
        : nothing}
      ${key === "detections_today" && this.config?.show_trend && days.length > 1
        ? html`<span class="trend">
            ${sparkline(days)}
            <bn-tooltip .text=${this.trendLines(days).join("\n")}></bn-tooltip>
          </span>`
        : nothing}
    </bn-stat-tile>`;
  }

  private trendLines(days: DailyCount[]): string[] {
    return days.map((d) =>
      this.localize("card.stats.trend_line", {
        date: formatIsoDate(d.date, this.hass),
        count: formatCount(d.count, this.hass?.locale),
      }),
    );
  }

  /** The trend's values for screen readers, outside the tile's button. */
  private renderTrendTable(days: DailyCount[]): TemplateResult {
    return html`<div class="bn-sr-only">
      <table>
        <caption>${this.localize("card.stats.trend_label", { count: days.length })}</caption>
        <thead>
          <tr>
            <th scope="col">${this.localize("card.stats.trend_day")}</th>
            <th scope="col">${this.localize("card.stats.trend_count")}</th>
          </tr>
        </thead>
        <tbody>
          ${days.map(
            (d) => html`<tr>
              <th scope="row">${formatIsoDate(d.date, this.hass)}</th>
              <td>${formatCount(d.count, this.hass?.locale)}</td>
            </tr>`,
          )}
        </tbody>
      </table>
    </div>`;
  }
}
