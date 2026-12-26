/**
 * `<bn-day-ribbon>`: 24 heat cells, one per hour of a day, midnight at the
 * left; more detections is more ink (architecture.md §17.1, §17.2).
 *
 * Static by default (one image with a spoken summary, hover tooltips for
 * mouse users), so it can sit inside a row that is itself a button. With
 * `interactive` it is one tab stop with arrow-key movement between cells,
 * the same tooltip on focus, and a visually hidden table of the numbers.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import { heatStep } from "../styles/tokens";
import type { SunTimes } from "../types/contract";
import { defineElement } from "../util/dom";
import { formatHour } from "../util/time";
import { BnElement, componentStyles } from "./base";
import "./bn-tooltip";
import type { BnTooltip } from "./bn-tooltip";
import { detectionCount, formatHourRange } from "./text";

const HOURS = 24;

export class BnDayRibbon extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
      }
      .ribbon {
        position: relative;
      }
      .cells {
        position: relative;
        display: grid;
        grid-template-columns: repeat(24, minmax(0, 1fr));
        gap: 2px;
        height: var(--bn-ribbon-height, 12px);
      }
      .ribbon[data-sun] .cells {
        margin-block: 3px;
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
      .cell:focus-visible {
        outline-offset: 1px;
      }
      .sun {
        position: absolute;
        top: -3px;
        bottom: -3px;
        width: 1px;
        background: var(--bn-text-2);
        pointer-events: none;
      }
      .axis {
        position: relative;
        height: 16px;
        margin-top: 4px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
      }
      .axis span {
        position: absolute;
        top: 0;
        white-space: nowrap;
      }
      @container (max-width: 119px) {
        .cells {
          gap: 1px;
        }
      }
      @container (max-width: 219px) {
        .axis .minor {
          display: none;
        }
      }
    `,
  ];

  /** Detections per local hour, 24 numbers (`SpeciesStats.hourly_counts`). */
  @property({ attribute: false }) counts: number[] | null = null;

  /**
   * The count that takes the darkest step. Default: this ribbon's own
   * maximum. Give the grid's maximum to make rows comparable (§18.4).
   */
  @property({ type: Number }) max?: number;

  /** Sunrise and sunset ticks. */
  @property({ attribute: false }) sun: SunTimes | null = null;

  /** Hour labels under the cells (0, 6, 12, 18). */
  @property({ type: Boolean, attribute: "hour-labels" }) hourLabels = false;

  /** What is counted, for the tooltip and the summary: a species name. */
  @property() name = "";

  /** One tab stop, arrow keys, focus tooltips and a hidden table. */
  @property({ type: Boolean }) interactive = false;

  @state() private focusIndex = 0;

  @query("bn-tooltip") private tooltip?: BnTooltip;

  private hoverIndex = -1;

  private get values(): number[] {
    const counts = this.counts ?? [];
    return Array.from({ length: HOURS }, (_, i) => {
      const n = counts[i];
      return typeof n === "number" && n > 0 ? n : 0;
    });
  }

  private cellText(hour: number, count: number): string {
    const text = this.t("component.ribbon.cell", {
      range: formatHourRange(hour, this.resolvedHass),
      count: detectionCount(count, this.resolvedHass),
    });
    return this.name ? `${this.name}, ${text}` : text;
  }

  private summary(values: number[]): string {
    const total = values.reduce((a, b) => a + b, 0);
    const prefix = this.name ? `${this.name}: ` : "";
    if (total === 0) return prefix + this.t("component.ribbon.summary_empty");
    const peak = values.indexOf(Math.max(...values));
    return (
      prefix +
      this.t("component.ribbon.summary", {
        total: detectionCount(total, this.resolvedHass),
        range: formatHourRange(peak, this.resolvedHass),
        count: values[peak] ?? 0,
      })
    );
  }

  private cellAt(index: number): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`.cell[data-hour="${index}"]`);
  }

  private showTip(index: number): void {
    const cell = this.cellAt(index);
    if (!cell) return;
    this.tooltip?.show(cell, this.cellText(index, this.values[index] ?? 0));
  }

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerType === "touch") return;
    const cells = this.renderRoot.querySelector<HTMLElement>(".cells");
    if (!cells) return;
    const rect = cells.getBoundingClientRect();
    if (rect.width <= 0) return;
    const index = Math.min(HOURS - 1, Math.max(0, Math.floor(((ev.clientX - rect.left) / rect.width) * HOURS)));
    if (index === this.hoverIndex) return;
    this.hoverIndex = index;
    this.showTip(index);
  };

  private readonly onPointerLeave = (): void => {
    this.hoverIndex = -1;
    this.tooltip?.hide();
  };

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    if (!this.interactive) return;
    let next = this.focusIndex;
    if (ev.key === "ArrowRight") next++;
    else if (ev.key === "ArrowLeft") next--;
    else if (ev.key === "Home") next = 0;
    else if (ev.key === "End") next = HOURS - 1;
    else if (ev.key === "Escape") {
      this.tooltip?.hide();
      return;
    } else return;
    ev.preventDefault();
    this.focusIndex = Math.min(HOURS - 1, Math.max(0, next));
    void this.updateComplete.then(() => {
      this.cellAt(this.focusIndex)?.focus();
      this.showTip(this.focusIndex);
    });
  };

  protected override render(): TemplateResult {
    const values = this.values;
    const max = this.max != null && this.max > 0 ? this.max : Math.max(...values);
    const hass = this.resolvedHass;
    const sun = this.sun;
    const interactive = this.interactive;
    return html`
      <div class="ribbon" ?data-sun=${Boolean(sun)}>
        <div
          class="cells"
          role=${interactive ? "group" : "img"}
          aria-label=${this.summary(values)}
          @pointermove=${this.onPointerMove}
          @pointerleave=${this.onPointerLeave}
          @keydown=${this.onKeydown}
          @focusout=${() => this.tooltip?.hide()}
        >
          ${values.map(
            (count, hour) =>
              html`<span
                class="cell"
                data-hour=${hour}
                data-step=${heatStep(count, max)}
                role=${interactive ? "img" : nothing}
                aria-label=${interactive ? this.cellText(hour, count) : nothing}
                tabindex=${interactive ? (hour === this.focusIndex ? "0" : "-1") : nothing}
                @focus=${interactive
                  ? () => {
                      this.focusIndex = hour;
                      this.showTip(hour);
                    }
                  : nothing}
              ></span>`,
          )}
          ${sun
            ? [sun.sunrise, sun.sunset].map(
                (minutes) =>
                  html`<span class="sun" style="left: ${((minutes / 1440) * 100).toFixed(2)}%"></span>`,
              )
            : nothing}
        </div>
        ${this.hourLabels
          ? html`<div class="axis" aria-hidden="true">
              ${[0, 6, 12, 18].map(
                (hour) =>
                  html`<span class=${hour % 12 === 0 ? "major" : "minor"} style="left: ${(hour / 24) * 100}%"
                    >${formatHour(hour, hass)}</span
                  >`,
              )}
            </div>`
          : nothing}
        <bn-tooltip manual .hass=${this.hass}></bn-tooltip>
        ${interactive
          ? html`<table class="sr-only">
              <caption>
                ${this.name || this.t("component.ribbon.caption")}
              </caption>
              <tbody>
                ${values.map(
                  (count, hour) =>
                    html`<tr>
                      <th scope="row">${formatHourRange(hour, hass)}</th>
                      <td>${count}</td>
                    </tr>`,
                )}
              </tbody>
            </table>`
          : nothing}
      </div>
    `;
  }
}

defineElement("bn-day-ribbon", BnDayRibbon);

declare global {
  interface HTMLElementTagNameMap {
    "bn-day-ribbon": BnDayRibbon;
  }
}
