/**
 * `<bn-stat-tile>`: one headline number over its label (architecture.md
 * §18.5). A single number is a tile, not a chart.
 *
 * Values are locale-formatted and compact from 10,000 ("12.9K"); `null` is
 * an en dash. The label wraps; nothing is truncated. Slots: `icon` sits
 * beside the value, the default slot under the label (a sparkline).
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import type { FrontendLocaleData } from "../types/ha";
import { defineElement } from "../util/dom";
import { formatCount, numberLocale } from "../util/format";
import { BnElement, componentStyles } from "./base";

/** `162`, `9,999`, then `12.9K`, `1.2M`. `null` gives an en dash. */
export function formatStat(
  value: number | null | undefined,
  locale: Pick<FrontendLocaleData, "language" | "number_format"> | undefined,
): string {
  if (value == null || !Number.isFinite(value)) return "–";
  if (Math.abs(value) < 10_000) return formatCount(value, locale);
  try {
    return new Intl.NumberFormat(numberLocale(locale), {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return formatCount(value, locale);
  }
}

export class BnStatTile extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .tile {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 2px;
        width: 100%;
        height: 100%;
        min-height: 44px;
        padding: 0;
        border: none;
        background: none;
        color: var(--bn-text);
        font: inherit;
        text-align: start;
      }
      button.tile {
        cursor: pointer;
        border-radius: var(--bn-radius-image);
      }
      .value {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 28px;
        line-height: 32px;
        font-weight: 500;
        font-variant-numeric: proportional-nums;
        overflow-wrap: anywhere;
      }
      .value ::slotted(*) {
        color: var(--bn-accent);
        --mdc-icon-size: 20px;
      }
      .label {
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .extra {
        align-self: stretch;
      }
      .extra ::slotted(*) {
        margin-top: 6px;
      }
    `,
  ];

  @property({ type: Number }) value: number | null = null;

  /** Text that replaces the formatted `value` (a duration, a name). */
  @property() text?: string;

  @property() label = "";

  /** Render as a button; listen for `click` on the element. */
  @property({ type: Boolean }) interactive = false;

  protected override render(): TemplateResult {
    const value = this.text ?? formatStat(this.value, this.resolvedHass?.locale);
    const body = html`
      <span class="value" part="value"><span>${value}</span><slot name="icon"></slot></span>
      ${this.label ? html`<span class="label" part="label">${this.label}</span>` : nothing}
      <span class="extra"><slot></slot></span>
    `;
    return this.interactive
      ? html`<button class="tile" type="button">${body}</button>`
      : html`<div class="tile">${body}</div>`;
  }
}

defineElement("bn-stat-tile", BnStatTile);

declare global {
  interface HTMLElementTagNameMap {
    "bn-stat-tile": BnStatTile;
  }
}
