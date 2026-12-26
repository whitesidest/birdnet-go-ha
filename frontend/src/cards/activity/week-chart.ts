/**
 * `<birdnet-go-activity-week-chart>`: the activity card's week view
 * (architecture.md §18.4). One column per day on a hairline baseline, the
 * highest and today's value labelled, day labels thinned to fit.
 *
 * One `role="grid"` with one tab stop: Left/Right/Home/End move, Enter or a
 * press opens that day in the day view. A visually hidden table holds the
 * numbers.
 *
 * Events: `day-select` (`detail.date`), bubbling.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import { BnElement, componentStyles } from "../../components/base";
import "../../components/bn-state";
import "../../components/bn-tooltip";
import type { BnTooltip } from "../../components/bn-tooltip";
import { detectionCount } from "../../components/text";
import { languageOf } from "../../localize/localize";
import type { ISODate } from "../../types/contract";
import { defineElement, fireEvent } from "../../util/dom";
import { formatCount } from "../../util/format";
import { formatIsoDate } from "../../util/time";
import { isRangeEmpty, labelStride, labelledColumns, peakIndex, type RangeModel } from "./transforms";

const PLOT_HEIGHT = 120;
const VALUE_LABEL_ROOM = 18;

export interface DaySelectDetail {
  date: ISODate;
}

export class BirdnetGoActivityWeekChart extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
        color: var(--bn-text);
        font-size: 14px;
        line-height: 20px;
      }
      .plot {
        position: relative;
        border-bottom: 1px solid var(--bn-rule);
      }
      .cols {
        display: grid;
        grid-template-columns: repeat(var(--n), minmax(0, 1fr));
        gap: 2px;
        height: ${PLOT_HEIGHT + VALUE_LABEL_ROOM}px;
      }
      .col {
        position: relative;
        display: flex;
        align-items: flex-end;
        justify-content: center;
        min-width: 0;
        border-radius: 4px 4px 0 0;
        cursor: pointer;
      }
      .col:hover {
        background: var(--bn-accent-wash);
      }
      .col:focus-visible {
        outline-offset: 1px;
        z-index: 1;
      }
      .bar {
        width: 100%;
        max-width: 24px;
        border-radius: 4px 4px 0 0;
        background: var(--bn-heat-4);
      }
      .value {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        pointer-events: none;
      }
      .labels {
        display: grid;
        grid-template-columns: repeat(var(--n), minmax(0, 1fr));
        gap: 2px;
        margin-top: 6px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
      }
      .day {
        display: flex;
        justify-content: center;
        min-width: 0;
        white-space: nowrap;
        visibility: hidden;
      }
      .day[data-wide] {
        visibility: visible;
      }
      /* Labels at the ends stay inside the plot. */
      .day:last-child {
        justify-content: flex-end;
      }
      .col:last-child .value {
        left: auto;
        right: 0;
        transform: none;
      }
      .col:first-child .value {
        left: 0;
        transform: none;
      }
      .day[data-today] {
        color: var(--bn-text);
        font-weight: 500;
        visibility: visible;
      }
      .empty {
        margin-top: 16px;
      }

      @container (max-width: 527px) {
        .day[data-wide] {
          visibility: hidden;
        }
        .day[data-medium] {
          visibility: visible;
        }
      }
      @container (max-width: 307px) {
        .day[data-medium] {
          visibility: hidden;
        }
        .day[data-narrow],
        .day[data-today] {
          visibility: visible;
        }
      }
    `,
  ];

  @property({ attribute: false }) range: RangeModel | null = null;

  /** Today's date (`summary.date`). */
  @property() today = "";

  @property() emptyHeading = "";
  @property() emptyMessage = "";

  @state() private focusIndex = -1;

  @query("bn-tooltip") private tooltip?: BnTooltip;

  private hoverIndex = -1;

  private longDate(date: ISODate): string {
    return date === this.today ? this.t("card.activity.today") : formatIsoDate(date, this.resolvedHass, "long");
  }

  private shortLabel(date: ISODate, dayCount: number): string {
    if (date === this.today) return this.t("card.activity.today");
    if (dayCount <= 7) return formatIsoDate(date, this.resolvedHass, "weekday");
    try {
      return new Intl.DateTimeFormat(languageOf(this.resolvedHass), { day: "numeric", timeZone: "UTC" }).format(
        new Date(`${date}T00:00:00Z`),
      );
    } catch {
      return date.slice(8);
    }
  }

  private columnText(index: number): string {
    const day = this.range?.days[index];
    if (!day) return "";
    return this.t("card.activity.day_cell", {
      date: this.longDate(day.date),
      count: detectionCount(day.count, this.resolvedHass),
    });
  }

  summary(): string {
    const range = this.range;
    if (!range) return "";
    const days = range.days.length;
    const peak = peakIndex(range.days.map((d) => d.count));
    const top = range.days[peak];
    if (!top) return this.t("card.activity.week_summary_empty", { days });
    return this.t("card.activity.week_summary", {
      days,
      date: this.longDate(top.date),
      count: formatCount(top.count, this.resolvedHass?.locale),
    });
  }

  private columnAt(index: number): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`.col[data-i="${index}"]`);
  }

  private select(index: number): void {
    const day = this.range?.days[index];
    if (day) fireEvent<DaySelectDetail>(this, "day-select", { date: day.date });
  }

  private moveTo(index: number): void {
    const n = this.range?.days.length ?? 0;
    if (!n) return;
    this.focusIndex = Math.min(n - 1, Math.max(0, index));
    void this.updateComplete.then(() => {
      const el = this.columnAt(this.focusIndex);
      el?.focus();
      if (el) this.tooltip?.show(el, this.columnText(this.focusIndex));
    });
  }

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    const n = this.range?.days.length ?? 0;
    const i = this.currentFocus(n);
    switch (ev.key) {
      case "ArrowRight":
        this.moveTo(i + 1);
        break;
      case "ArrowLeft":
        this.moveTo(i - 1);
        break;
      case "Home":
        this.moveTo(0);
        break;
      case "End":
        this.moveTo(n - 1);
        break;
      case "Enter":
      case " ":
        this.select(i);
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
    const el = (ev.target as HTMLElement | null)?.closest<HTMLElement>(".col");
    if (!el) return;
    this.focusIndex = Number(el.dataset.i);
    let keyboard = true;
    try {
      keyboard = el.matches(":focus-visible");
    } catch {
      keyboard = true;
    }
    if (keyboard) this.tooltip?.show(el, this.columnText(this.focusIndex));
  };

  private readonly onPointerOver = (ev: PointerEvent): void => {
    if (ev.pointerType === "touch") return;
    const el = (ev.target as Element | null)?.closest<HTMLElement>(".col");
    if (!el) return;
    const i = Number(el.dataset.i);
    if (i === this.hoverIndex) return;
    this.hoverIndex = i;
    this.tooltip?.show(el, this.columnText(i));
  };

  private readonly onPointerLeave = (): void => {
    this.hoverIndex = -1;
    this.tooltip?.hide();
  };

  /** The tab stop: the focused column, else today. */
  private currentFocus(n: number): number {
    return this.focusIndex >= 0 && this.focusIndex < n ? this.focusIndex : n - 1;
  }

  protected override render(): TemplateResult | typeof nothing {
    const range = this.range;
    if (!range) return nothing;
    const n = range.days.length;
    const counts = range.days.map((d) => d.count);
    const max = Math.max(0, ...counts);
    const heights = counts.map((c) => (max > 0 && c > 0 ? Math.max(2, Math.round((c / max) * PLOT_HEIGHT)) : 0));
    // With narrow columns a label is wider than its column: lift it above the neighbours.
    const labelBase = (i: number) =>
      n > 7 ? Math.max(heights[i - 1] ?? 0, heights[i] ?? 0, heights[i + 1] ?? 0) : (heights[i] ?? 0);
    const labelled = new Set(labelledColumns(counts));
    const stride = labelStride(n);
    const focus = this.currentFocus(n);
    const locale = this.resolvedHass?.locale;
    const empty = isRangeEmpty(range);
    const on = (back: number, every: number) => back % every === 0;

    return html`
      <div class="plot" style="--n: ${n}">
        <div
          class="cols"
          role="grid"
          aria-label=${this.summary()}
          @keydown=${this.onKeydown}
          @focusin=${this.onFocusIn}
          @focusout=${() => this.tooltip?.hide()}
          @pointerover=${this.onPointerOver}
          @pointerleave=${this.onPointerLeave}
        >
          <div role="row" style="display: contents">
            ${range.days.map((day, i) => {
              const height = heights[i] ?? 0;
              return html`<span
                class="col"
                role="gridcell"
                data-i=${i}
                tabindex=${i === focus ? "0" : "-1"}
                aria-label=${this.t("card.activity.day_cell_action", {
                  date: this.longDate(day.date),
                  count: detectionCount(day.count, this.resolvedHass),
                })}
                @click=${() => this.select(i)}
              >
                ${height ? html`<span class="bar" style="height: ${height}px"></span>` : nothing}
                ${labelled.has(i)
                  ? html`<span class="value" style="bottom: ${labelBase(i) + 2}px" aria-hidden="true"
                      >${formatCount(day.count, locale)}</span
                    >`
                  : nothing}
              </span>`;
            })}
          </div>
        </div>
      </div>
      <div class="labels" style="--n: ${n}" aria-hidden="true">
        ${range.days.map((day, i) => {
          const back = n - 1 - i;
          return html`<span
            class="day"
            ?data-today=${day.date === this.today}
            ?data-wide=${on(back, stride.wide)}
            ?data-medium=${on(back, stride.medium)}
            ?data-narrow=${on(back, stride.narrow)}
            ><span>${this.shortLabel(day.date, n)}</span></span
          >`;
        })}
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
        : nothing}
      <table class="sr-only">
        <caption>
          ${this.summary()}
        </caption>
        <thead>
          <tr>
            <th scope="col">${this.t("card.activity.table_date")}</th>
            <th scope="col">${this.t("card.activity.table_count")}</th>
          </tr>
        </thead>
        <tbody>
          ${range.days.map(
            (day) =>
              html`<tr>
                <th scope="row">${this.longDate(day.date)}</th>
                <td>${formatCount(day.count, locale)}</td>
              </tr>`,
          )}
        </tbody>
      </table>
      <bn-tooltip manual .hass=${this.hass}></bn-tooltip>
    `;
  }
}

defineElement("birdnet-go-activity-week-chart", BirdnetGoActivityWeekChart);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-activity-week-chart": BirdnetGoActivityWeekChart;
  }
}
