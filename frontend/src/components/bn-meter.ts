/**
 * `<bn-meter>`: a ratio against a limit, as a thin track and fill
 * (architecture.md §17.4 chart rules, §18.3, §18.6).
 *
 * The fill is the accent until `warn` or `bad` is reached, or whatever
 * `tone` says. A status colour never stands alone: with a figure, the meter
 * puts a warning or error icon beside it, labelled for screen readers.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { formatPercent } from "../util/format";
import { BnElement, componentStyles } from "./base";
import { icon, mdiAlert, mdiAlertCircle } from "./icons";

export type MeterTone = "accent" | "warn" | "bad";

/** The tone of `value` given optional thresholds: `bad` wins over `warn`. */
export function meterTone(value: number | null, warn?: number, bad?: number): MeterTone {
  if (value == null) return "accent";
  if (bad != null && value >= bad) return "bad";
  if (warn != null && value >= warn) return "warn";
  return "accent";
}

export class BnMeter extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .track {
        flex: 1 1 auto;
        min-width: 24px;
        height: var(--bn-meter-height, 6px);
        border-radius: calc(var(--bn-meter-height, 6px) / 2);
        background: var(--bn-track);
        overflow: hidden;
      }
      .fill {
        height: 100%;
        /* Square at the baseline (the track clips it), round at the data end. */
        border-radius: 0 calc(var(--bn-meter-height, 6px) / 2) calc(var(--bn-meter-height, 6px) / 2) 0;
        background: var(--bn-accent);
      }
      :host([live]) .fill {
        transition: width var(--bn-duration) ease-out;
      }
      .fill[data-tone="warn"] {
        background: var(--bn-warn);
      }
      .fill[data-tone="bad"] {
        background: var(--bn-bad);
      }
      .figure {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: 4px;
        flex: none;
        min-width: var(--bn-meter-figure-width, 0);
        color: var(--bn-text);
        font-size: 14px;
        line-height: 20px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .figure[data-muted] {
        color: var(--bn-text-2);
      }
      .figure .bn-icon {
        --mdc-icon-size: 16px;
      }
      .figure[data-tone="warn"] .bn-icon {
        color: var(--bn-warn);
      }
      .figure[data-tone="bad"] .bn-icon {
        color: var(--bn-bad);
      }
    `,
  ];

  /** 0 to `max`. `null` draws an empty track. */
  @property({ type: Number }) value: number | null = null;

  @property({ type: Number }) max = 100;

  /** From this value the fill is the warning colour. */
  @property({ type: Number }) warn?: number;

  /** From this value the fill is the error colour. */
  @property({ type: Number }) bad?: number;

  /** Forces the tone, whatever the thresholds say (a clipping level meter). */
  @property() tone?: MeterTone;

  /** Accessible name, e.g. "Disk". */
  @property() label = "";

  /**
   * Text at the right of the track. Leave unset for no figure, or set
   * `percent` to show the value as a whole percentage.
   */
  @property() figure?: string;

  @property({ type: Boolean }) percent = false;

  /** Shows `figure` in the secondary colour ("Level unavailable"). */
  @property({ type: Boolean }) muted = false;

  /** Ease width changes over 200 ms, for values that update live. */
  @property({ type: Boolean, reflect: true }) live = false;

  protected override render(): TemplateResult {
    const value = this.value == null || !Number.isFinite(this.value) ? null : this.value;
    const max = this.max > 0 ? this.max : 100;
    const ratio = value == null ? 0 : Math.min(1, Math.max(0, value / max));
    const tone = this.tone ?? meterTone(value, this.warn, this.bad);
    const figure =
      this.figure ?? (this.percent ? formatPercent(value, this.resolvedHass?.locale) : undefined);
    const toneLabel = tone === "accent" ? "" : this.t(`component.meter.${tone}`);
    return html`
      <div
        class="track"
        part="track"
        role="meter"
        aria-label=${this.label || nothing}
        aria-valuemin="0"
        aria-valuemax=${max}
        aria-valuenow=${value ?? nothing}
        aria-valuetext=${figure
          ? toneLabel
            ? `${figure}, ${toneLabel}`
            : figure
          : value == null
            ? this.t("common.unknown")
            : nothing}
      >
        <div class="fill" data-tone=${tone} style="width: ${(ratio * 100).toFixed(2)}%"></div>
      </div>
      ${figure === undefined
        ? nothing
        : html`<span class="figure" part="figure" data-tone=${tone} ?data-muted=${this.muted} aria-hidden="true">
            ${tone === "accent" ? nothing : icon(tone === "bad" ? mdiAlertCircle : mdiAlert)}
            <span>${figure}</span>
          </span>`}
    `;
  }
}

defineElement("bn-meter", BnMeter);

declare global {
  interface HTMLElementTagNameMap {
    "bn-meter": BnMeter;
  }
}
