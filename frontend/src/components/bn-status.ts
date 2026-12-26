/**
 * `<bn-status>`: a status as an icon (or a dot) plus words. The colour sits
 * in the mark; the words, in the slot, stay in the text colour and carry
 * the meaning on their own (architecture.md §17.4 rule 6).
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { BnElement, componentStyles } from "./base";
import { icon, mdiAlert, mdiAlertCircle, mdiCheckCircle } from "./icons";

export type StatusTone = "good" | "warn" | "bad" | "neutral";

const ICONS: Record<Exclude<StatusTone, "neutral">, string> = {
  good: mdiCheckCircle,
  warn: mdiAlert,
  bad: mdiAlertCircle,
};

export class BnStatus extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
        color: var(--bn-text);
        font-size: 14px;
        line-height: 20px;
      }
      .mark {
        display: grid;
        place-items: center;
        flex: none;
        width: 20px;
        height: 20px;
        color: var(--bn-text-2);
        --mdc-icon-size: 20px;
      }
      :host([tone="good"]) .mark {
        color: var(--bn-good);
      }
      :host([tone="warn"]) .mark {
        color: var(--bn-warn);
      }
      :host([tone="bad"]) .mark {
        color: var(--bn-bad);
      }
      :host([dot]) {
        gap: 6px;
      }
      :host([dot]) .mark {
        width: 12px;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: currentColor;
      }
      /* A quiet source is an outline, so it differs from "heard" in shape too. */
      :host([tone="neutral"]) .dot {
        background: none;
        border: 1.5px solid currentColor;
      }
      .text {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      ::slotted([slot="detail"]) {
        display: block;
        color: var(--bn-text-2);
      }
    `,
  ];

  @property({ reflect: true }) tone: StatusTone = "neutral";

  /** A small dot instead of an icon, for dense lines ("Heard 2 minutes ago"). */
  @property({ type: Boolean, reflect: true }) dot = false;

  protected override render(): TemplateResult {
    const tone = this.tone;
    const mark =
      this.dot || tone === "neutral" || !(tone in ICONS)
        ? html`<span class="dot"></span>`
        : icon(ICONS[tone as keyof typeof ICONS]);
    return html`
      <span class="mark" aria-hidden="true">${mark}</span>
      <span class="text"><slot></slot><slot name="detail"></slot></span>
    `;
  }
}

defineElement("bn-status", BnStatus);

declare global {
  interface HTMLElementTagNameMap {
    "bn-status": BnStatus;
  }
}
