/**
 * `<birdnet-go-activity-day-chart>`: the activity card's day view
 * (architecture.md §18.4). Hourly totals as columns with the night tinted
 * and sunrise and sunset marked, then one heat row per species on a scale
 * shared by the whole grid, the hour axis, "Show more" and the legend.
 *
 * The plot is one `role="grid"` with one tab stop: arrow keys move between
 * hours and rows, Home/End jump, Enter on a species row opens its details.
 * The focused or hovered mark shows the same tooltip; a visually hidden
 * table holds every number.
 *
 * Events: `species-select` (`detail.scientificName`), bubbling.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import { BnElement, componentStyles } from "../../components/base";
import "../../components/bn-state";
import "../../components/bn-tooltip";
import type { BnTooltip } from "../../components/bn-tooltip";
import { icon } from "../../components/icons";
import { detectionCount, formatHourRange } from "../../components/text";
import type { SpeciesStats } from "../../types/contract";
import { defineElement, fireEvent } from "../../util/dom";
import { formatCount } from "../../util/format";
import { formatHour, formatMinutes } from "../../util/time";
import { mdiWeatherNight, mdiWhiteBalanceSunny } from "./icons";
import {
  HOURS,
  cellStep,
  gridMax,
  heatRanges,
  isDayEmpty,
  peakIndex,
  showMoreStep,
  sunLayout,
  visibleRows,
  type DayModel,
  type HeatRange,
} from "./transforms";

/** Totals plot height and the room kept above the tallest column for its label. */
const STRIP_HEIGHT = 56;
const PEAK_LABEL_ROOM = 18;

const HOUR_LIST = Array.from({ length: HOURS }, (_, h) => h);

export interface SpeciesSelectDetail {
  scientificName: string;
}

export class BirdnetGoActivityDayChart extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
        --label-w: clamp(88px, 32%, 168px);
        --count-w: 5ch;
        color: var(--bn-text);
        font-size: 14px;
        line-height: 20px;
      }
      .r {
        position: relative;
        display: grid;
        grid-template-columns: var(--label-w) minmax(0, 1fr) var(--count-w);
        grid-template-areas: "label plot count";
        column-gap: 12px;
        align-items: center;
      }
      .label {
        grid-area: label;
        min-width: 0;
      }
      .plot {
        grid-area: plot;
        position: relative;
        min-width: 0;
      }
      .count {
        grid-area: count;
        color: var(--bn-text-2);
        text-align: end;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .hours {
        position: relative;
        display: grid;
        grid-template-columns: repeat(24, minmax(0, 1fr));
        gap: 2px;
      }

      /* ---- Sun labels --------------------------------------------------- */
      .sunrow .plot {
        height: 20px;
      }
      .sun-label {
        position: absolute;
        bottom: 2px;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        --mdc-icon-size: 14px;
      }
      .sun-label[data-side="before"] {
        transform: translateX(calc(-100% - 4px));
      }
      .sun-label[data-side="after"] {
        transform: translateX(4px);
      }

      /* ---- Totals strip ------------------------------------------------- */
      .totals .plot {
        border-bottom: 1px solid var(--bn-rule);
      }
      .totals .hours {
        height: ${STRIP_HEIGHT}px;
      }
      /* A faint wash, lighter than the empty heat cells (--bn-track), so the
         night reads as context behind the columns, not as data. */
      .night {
        position: absolute;
        top: 0;
        bottom: 0;
        background: color-mix(in oklab, var(--bn-text) 3.5%, transparent);
      }
      .sun-line {
        position: absolute;
        top: -6px;
        bottom: 0;
        width: 1px;
        background: var(--bn-text-2);
        opacity: 0.7;
      }
      .col {
        position: relative;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        min-width: 0;
      }
      .bar {
        width: 100%;
        max-width: 24px;
        border-radius: 4px 4px 0 0;
        background: var(--bn-heat-4);
      }
      .peak {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        color: var(--bn-text);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        pointer-events: none;
        padding-inline: 2px;
        border-radius: 2px;
        background: var(--bn-surface);
      }

      /* ---- Species rows ------------------------------------------------- */
      .rows {
        margin-top: 8px;
      }
      .species {
        min-height: 36px;
        cursor: pointer;
      }
      .species .hours {
        height: 14px;
      }
      .name {
        display: block;
        padding-block: 4px;
        overflow-wrap: break-word;
        hyphens: auto;
        border-radius: 4px;
      }
      .species:hover .name {
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .cell {
        border-radius: 2px;
        background: var(--bn-heat-0);
      }
      .cell[data-step="1"] {
        background: var(--bn-heat-1);
      }
      .cell[data-step="2"] {
        background: var(--bn-heat-2);
      }
      .cell[data-step="3"] {
        background: var(--bn-heat-3);
      }
      .cell[data-step="4"] {
        background: var(--bn-heat-4);
      }
      .cell:focus-visible,
      .col:focus-visible {
        outline-offset: 1px;
        z-index: 1;
      }

      /* ---- Axis --------------------------------------------------------- */
      .axis .plot {
        container: axis / inline-size;
        height: 16px;
        margin-top: 6px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
      }
      /* Each label starts at its hour boundary, beside a short tick. */
      .tick {
        position: absolute;
        top: 0;
        padding-inline-start: 3px;
        border-inline-start: 1px solid var(--bn-rule);
        white-space: nowrap;
      }
      .tick.t3 {
        display: none;
      }

      /* Totals only (no rows, or nothing heard): the plot takes the full width. */
      .chart[data-totals-only] .r {
        grid-template-columns: 0 minmax(0, 1fr) 0;
        grid-template-areas: "label plot count";
        column-gap: 0;
      }
      .chart[data-totals-only] .r > .count {
        display: none;
      }

      /* ---- Empty and footer --------------------------------------------- */
      .empty {
        margin-top: 16px;
      }
      .footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 16px;
        margin-top: 12px;
      }
      .legend {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
      }
      .swatches {
        display: inline-flex;
      }
      .swatch {
        position: relative;
        display: inline-grid;
        place-items: center;
        width: 16px;
        height: 24px;
      }
      .swatch::before {
        content: "";
        width: 14px;
        height: 14px;
        border-radius: 2px;
        background: var(--bn-heat-0);
      }
      .swatch[data-step="1"]::before {
        background: var(--bn-heat-1);
      }
      .swatch[data-step="2"]::before {
        background: var(--bn-heat-2);
      }
      .swatch[data-step="3"]::before {
        background: var(--bn-heat-3);
      }
      .swatch[data-step="4"]::before {
        background: var(--bn-heat-4);
      }
      .more {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-inline-end: -12px;
      }
      .more .hint {
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
      }
      button.link {
        min-height: 44px;
        padding: 0 12px;
        border: none;
        border-radius: var(--bn-radius-image);
        background: none;
        color: var(--bn-accent);
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
      }
      button.link:hover {
        background: var(--bn-accent-wash);
      }

      /* The hour axis follows the width of the plot itself. */
      @container axis (min-width: 400px) {
        .tick.t3 {
          display: block;
        }
      }
      @container axis (max-width: 169px) {
        .tick.t6 {
          display: none;
        }
      }

      /* Narrow (card below 340 px): names above their row, cells full width. */
      @container (max-width: 307px) {
        .r {
          grid-template-columns: minmax(0, 1fr) auto;
          grid-template-areas:
            "label count"
            "plot plot";
          row-gap: 2px;
        }
        .r.bare {
          grid-template-columns: minmax(0, 1fr);
          grid-template-areas: "plot";
        }
        .r.bare > .label,
        .r.bare > .count {
          display: none;
        }
        .species {
          min-height: 0;
          padding-block: 4px 6px;
        }
        .name {
          padding-block: 2px;
        }
        .more .hint {
          display: none;
        }
      }
    `,
  ];

  /** The day to draw. */
  @property({ attribute: false }) day: DayModel | null = null;

  /** "today", "Friday 25 December": used in the summary and empty copy. */
  @property() dayLabel = "";

  /** Species rows before "Show more" (`rows` option); 0 is totals only. */
  @property({ type: Number }) rows = 6;

  @property({ type: Boolean, attribute: "show-sun" }) showSun = true;

  /** Heading and line shown in the plot area when nothing was heard. */
  @property() emptyHeading = "";
  @property() emptyMessage = "";

  /** Rows added by "Show more". */
  @state() private extra = 0;

  /** The roving focus: row 0 is the totals, 1… the species; column -1 the name. */
  @state() private focusRow = 0;
  @state() private focusCol = 0;

  @query("bn-tooltip") private tooltip?: BnTooltip;

  private hoverKey = "";

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("day")) {
      const previous = changed.get("day") as DayModel | null | undefined;
      if (previous && this.day && previous.date !== this.day.date) this.extra = 0;
    }
  }

  // ---- Data -------------------------------------------------------------

  private get shownRows(): SpeciesStats[] {
    return this.day ? visibleRows(this.day.species, this.rows, this.extra) : [];
  }

  private get isEmpty(): boolean {
    return !this.day || isDayEmpty(this.day);
  }

  private countText(count: number): string {
    return detectionCount(count, this.resolvedHass);
  }

  private rangeText(hour: number): string {
    return formatHourRange(hour, this.resolvedHass);
  }

  private cellText(row: number, hour: number): string {
    const day = this.day;
    if (!day) return "";
    if (row === 0) {
      return this.t("card.activity.total_cell", {
        range: this.rangeText(hour),
        count: this.countText(day.hourly[hour] ?? 0),
      });
    }
    const species = this.shownRows[row - 1];
    if (!species) return "";
    return this.t("card.activity.cell", {
      name: species.species.common_name,
      range: this.rangeText(hour),
      count: this.countText(species.hourly_counts?.[hour] ?? 0),
    });
  }

  private rowText(species: SpeciesStats): string {
    return this.t("card.activity.row_label", {
      name: species.species.common_name,
      count: this.countText(species.count),
    });
  }

  /** The chart's spoken summary (§18.4). */
  summary(): string {
    const day = this.day;
    const label = this.dayLabel;
    if (!day) return "";
    const peak = peakIndex(day.hourly);
    if (peak < 0) return this.t("card.activity.day_summary_empty", { day: label });
    return this.t("card.activity.day_summary", {
      day: label,
      range: this.rangeText(peak),
      count: formatCount(day.hourly[peak] ?? 0, this.resolvedHass?.locale),
    });
  }

  private legendText(range: HeatRange | null): string {
    if (!range) return this.t("card.activity.legend_unused");
    if (range.step === 0) return this.t("card.activity.legend_none");
    const locale = this.resolvedHass?.locale;
    if (range.min === range.max) return this.t("card.activity.legend_single", { count: formatCount(range.min, locale) });
    return this.t("card.activity.legend_range", {
      min: formatCount(range.min, locale),
      max: formatCount(range.max, locale),
    });
  }

  // ---- Interaction --------------------------------------------------------

  private get rowCount(): number {
    return 1 + (this.isEmpty ? 0 : this.shownRows.length);
  }

  private target(row: number, col: number): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`[data-r="${row}"][data-c="${col}"]`);
  }

  private select(row: number): void {
    const species = this.shownRows[row - 1];
    if (!species) return;
    fireEvent<SpeciesSelectDetail>(this, "species-select", {
      scientificName: species.species.scientific_name,
    });
  }

  private moveTo(row: number, col: number): void {
    const last = this.rowCount - 1;
    const r = Math.min(last, Math.max(0, row));
    const c = Math.min(HOURS - 1, Math.max(r === 0 ? 0 : -1, col));
    this.focusRow = r;
    this.focusCol = c;
    void this.updateComplete.then(() => {
      const el = this.target(r, c);
      el?.focus();
      if (el && c >= 0) this.tooltip?.show(el, this.cellText(r, c));
      else this.tooltip?.hide();
    });
  }

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    const r = this.focusRow;
    const c = this.focusCol;
    const ctrl = ev.ctrlKey || ev.metaKey;
    switch (ev.key) {
      case "ArrowRight":
        this.moveTo(r, c + 1);
        break;
      case "ArrowLeft":
        this.moveTo(r, c - 1);
        break;
      case "ArrowDown":
        this.moveTo(r + 1, c);
        break;
      case "ArrowUp":
        this.moveTo(r - 1, c);
        break;
      case "Home":
        if (ctrl) this.moveTo(0, 0);
        else this.moveTo(r, -1);
        break;
      case "End":
        if (ctrl) this.moveTo(this.rowCount - 1, HOURS - 1);
        else this.moveTo(r, HOURS - 1);
        break;
      case "Enter":
      case " ":
        if (r === 0) return;
        this.select(r);
        break;
      case "Escape":
        this.tooltip?.hide();
        return;
      default:
        return;
    }
    ev.preventDefault();
  };

  private readonly onFocusIn = (ev: FocusEvent): void => {
    const el = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-r][data-c]");
    if (!el) return;
    const r = Number(el.dataset.r);
    const c = Number(el.dataset.c);
    this.focusRow = r;
    this.focusCol = c;
    let keyboard = true;
    try {
      keyboard = el.matches(":focus-visible");
    } catch {
      keyboard = true;
    }
    if (keyboard && c >= 0) this.tooltip?.show(el, this.cellText(r, c));
  };

  /** Hover: the hour under the pointer, anywhere in a row's plot. */
  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerType === "touch") return;
    const row = (ev.target as Element | null)?.closest<HTMLElement>("[data-row]");
    const plot = row?.querySelector<HTMLElement>(".hours");
    if (!row || !plot) return this.clearHover();
    const rect = plot.getBoundingClientRect();
    if (rect.width <= 0 || ev.clientX < rect.left || ev.clientX > rect.right) return this.clearHover();
    const hour = Math.min(HOURS - 1, Math.max(0, Math.floor(((ev.clientX - rect.left) / rect.width) * HOURS)));
    const r = Number(row.dataset.row);
    const key = `${r}:${hour}`;
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    const el = this.target(r, hour);
    if (el) this.tooltip?.show(el, this.cellText(r, hour));
  };

  private readonly clearHover = (): void => {
    if (!this.hoverKey) return;
    this.hoverKey = "";
    this.tooltip?.hide();
  };

  private readonly onClick = (ev: MouseEvent): void => {
    const row = (ev.target as Element | null)?.closest<HTMLElement>("[data-row]");
    const r = Number(row?.dataset.row ?? 0);
    if (r > 0) this.select(r);
  };

  // ---- Rendering ----------------------------------------------------------

  protected override render(): TemplateResult | typeof nothing {
    const day = this.day;
    if (!day) return nothing;
    const hass = this.resolvedHass;
    const empty = this.isEmpty;
    const rows = empty ? [] : this.shownRows;
    const max = gridMax(day.species);
    const sun = this.showSun ? sunLayout(day.sun) : null;
    // Keep the roving tab stop on something that exists.
    if (this.focusRow > rows.length) this.focusRow = rows.length;
    if (this.focusRow === 0 && this.focusCol < 0) this.focusCol = 0;
    const tab = (r: number, c: number) => (r === this.focusRow && c === this.focusCol ? "0" : "-1");

    return html`<div class="chart" ?data-totals-only=${rows.length === 0}>
      ${sun && day.sun ? this.renderSunRow(sun, day.sun.sunrise, day.sun.sunset) : nothing}
      <div
        class="grid"
        role="grid"
        aria-label=${this.summary()}
        aria-rowcount=${1 + rows.length}
        @keydown=${this.onKeydown}
        @focusin=${this.onFocusIn}
        @focusout=${() => this.tooltip?.hide()}
        @pointermove=${this.onPointerMove}
        @pointerleave=${this.clearHover}
        @click=${this.onClick}
      >
        ${this.renderTotals(day.hourly, sun, tab)}
        ${rows.length
          ? html`<div class="rows" role="presentation">
              ${rows.map((species, i) => this.renderRow(species, i + 1, max, tab))}
            </div>`
          : nothing}
      </div>
      <div class="r bare axis" aria-hidden="true">
        <span class="label"></span>
        <div class="plot">
          ${HOUR_LIST.filter((h) => h % 3 === 0).map(
            (h) =>
              html`<span
                class="tick ${h % 12 === 0 ? "t12" : h % 6 === 0 ? "t6" : "t3"}"
                data-hour=${h}
                style="left: ${(h / HOURS) * 100}%"
                >${formatHour(h, hass)}</span
              >`,
          )}
        </div>
        <span class="count"></span>
      </div>
      ${empty
        ? html`<bn-state
            class="empty"
            kind="empty"
            compact
            .hass=${this.hass}
            .heading=${this.emptyHeading}
            .message=${this.emptyMessage}
          ></bn-state>`
        : this.renderFooter(day, max)}
      ${empty ? nothing : this.renderTable(day, rows)}
      <bn-tooltip manual .hass=${this.hass}></bn-tooltip>
    </div>`;
  }

  private renderSunRow(sun: NonNullable<ReturnType<typeof sunLayout>>, rise: number, set: number): TemplateResult {
    const hass = this.resolvedHass;
    // Labels sit outside the day: sunrise to the left of its line, sunset to
    // the right, unless that would run off the plot.
    const riseSide = sun.sunrise >= 0.28 ? "before" : "after";
    const setSide = sun.sunset <= 0.72 ? "after" : "before";
    return html`<div class="r bare sunrow">
      <span class="label"></span>
      <div class="plot">
        <span
          class="sun-label"
          data-side=${riseSide}
          style="left: ${(sun.sunrise * 100).toFixed(2)}%"
          aria-label=${this.t("card.activity.sunrise", { time: formatMinutes(rise, hass) })}
          >${icon(mdiWhiteBalanceSunny)}${formatMinutes(rise, hass)}</span
        >
        <span
          class="sun-label"
          data-side=${setSide}
          style="left: ${(sun.sunset * 100).toFixed(2)}%"
          aria-label=${this.t("card.activity.sunset", { time: formatMinutes(set, hass) })}
          >${icon(mdiWeatherNight)}${formatMinutes(set, hass)}</span
        >
      </div>
      <span class="count"></span>
    </div>`;
  }

  private renderTotals(
    hourly: number[],
    sun: ReturnType<typeof sunLayout>,
    tab: (r: number, c: number) => string,
  ): TemplateResult {
    const max = Math.max(0, ...hourly);
    const peak = peakIndex(hourly);
    const scale = STRIP_HEIGHT - PEAK_LABEL_ROOM;
    const pct = (f: number) => `${(f * 100).toFixed(2)}%`;
    return html`<div class="r bare totals" role="row" data-row="0" aria-rowindex="1">
      <span class="label" role="rowheader"><span class="sr-only">${this.t("card.activity.all_species")}</span></span>
      <div class="plot">
        ${sun
          ? html`<span class="night" style="left: 0; width: ${pct(sun.dawn)}"></span>
              <span class="night" style="left: ${pct(sun.dusk)}; right: 0"></span>
              <span class="sun-line" style="left: ${pct(sun.sunrise)}"></span>
              <span class="sun-line" style="left: ${pct(sun.sunset)}"></span>`
          : nothing}
        <div class="hours">
          ${hourly.map((count, hour) => {
            const height = max > 0 && count > 0 ? Math.max(2, Math.round((count / max) * scale)) : 0;
            return html`<span
              class="col"
              role="gridcell"
              data-r="0"
              data-c=${hour}
              tabindex=${tab(0, hour)}
              aria-label=${this.cellText(0, hour)}
            >
              ${height ? html`<span class="bar" style="height: ${height}px"></span>` : nothing}
              ${hour === peak
                ? html`<span class="peak" style="bottom: ${height + 2}px" aria-hidden="true"
                    >${formatCount(count, this.resolvedHass?.locale)}</span
                  >`
                : nothing}
            </span>`;
          })}
        </div>
      </div>
      <span class="count"></span>
    </div>`;
  }

  private renderRow(
    species: SpeciesStats,
    row: number,
    max: number,
    tab: (r: number, c: number) => string,
  ): TemplateResult {
    const counts = species.hourly_counts ?? [];
    return html`<div class="r species" role="row" data-row=${row} aria-rowindex=${row + 1}>
      <span class="label" role="rowheader">
        <span class="name" data-r=${row} data-c="-1" tabindex=${tab(row, -1)} aria-label=${this.rowText(species)}
          >${species.species.common_name}</span
        >
      </span>
      <div class="plot">
        <div class="hours">
          ${HOUR_LIST.map((hour) => {
            const count = counts[hour] ?? 0;
            return html`<span
              class="cell"
              role="gridcell"
              data-r=${row}
              data-c=${hour}
              data-step=${cellStep(count, max)}
              tabindex=${tab(row, hour)}
              aria-label=${this.cellText(row, hour)}
            ></span>`;
          })}
        </div>
      </div>
      <span class="count" aria-hidden="true">${formatCount(species.count, this.resolvedHass?.locale)}</span>
    </div>`;
  }

  private renderFooter(day: DayModel, max: number): TemplateResult | typeof nothing {
    if (this.rows <= 0) return nothing;
    const ranges = heatRanges(max);
    const total = day.species.length;
    const shown = Math.min(total, this.shownRows.length);
    const hidden = total - shown;
    const step = showMoreStep(this.rows);
    const legendLabel = `${this.t("card.activity.legend_label")}: ${ranges
      .map((r) => this.legendText(r))
      .join("; ")}`;
    return html`<div class="footer">
      <div class="legend" role="img" aria-label=${legendLabel}>
        <span aria-hidden="true">${this.t("card.activity.fewer")}</span>
        <span class="swatches" aria-hidden="true">
          ${ranges.map(
            (range, step) =>
              html`<span class="swatch" data-step=${step}
                ><bn-tooltip .hass=${this.hass} .text=${this.legendText(range)}></bn-tooltip
              ></span>`,
          )}
        </span>
        <span aria-hidden="true">${this.t("card.activity.more")}</span>
      </div>
      ${hidden > 0 || this.extra > 0
        ? html`<div class="more">
            ${hidden > 0
              ? html`<span class="hint">${this.t("card.activity.more_species_hint", { count: hidden })}</span>
                  <button class="link" type="button" @click=${() => (this.extra += step)}>
                    ${this.t("card.activity.show_more", { count: Math.min(step, hidden) })}
                  </button>`
              : html`<button class="link" type="button" @click=${() => (this.extra = 0)}>
                  ${this.t("card.activity.show_fewer")}
                </button>`}
          </div>`
        : nothing}
    </div>`;
  }

  private renderTable(day: DayModel, rows: SpeciesStats[]): TemplateResult {
    const hass = this.resolvedHass;
    const locale = hass?.locale;
    return html`<div class="sr-only"><table>
      <caption>
        ${this.summary()}
      </caption>
      <thead>
        <tr>
          <th scope="col">${this.t("card.activity.table_species")}</th>
          ${HOUR_LIST.map((h) => html`<th scope="col">${this.rangeText(h)}</th>`)}
          <th scope="col">${this.t("card.activity.table_count")}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">${this.t("card.activity.all_species")}</th>
          ${day.hourly.map((n) => html`<td>${formatCount(n, locale)}</td>`)}
          <td>${formatCount(day.total, locale)}</td>
        </tr>
        ${rows.map(
          (s) =>
            html`<tr>
              <th scope="row">${s.species.common_name}</th>
              ${HOUR_LIST.map((h) => html`<td>${formatCount(s.hourly_counts?.[h] ?? 0, locale)}</td>`)}
              <td>${formatCount(s.count, locale)}</td>
            </tr>`,
        )}
      </tbody>
    </table></div>`;
  }
}

defineElement("birdnet-go-activity-day-chart", BirdnetGoActivityDayChart);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-activity-day-chart": BirdnetGoActivityDayChart;
  }
}
