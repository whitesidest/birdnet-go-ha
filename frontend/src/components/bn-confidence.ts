/**
 * `<bn-confidence>`: a detection's confidence as one figure, "95%
 * confidence" or just "95%". Deliberately no meter and no colour coding
 * (architecture.md §18.1): the number is the whole message.
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { formatConfidence } from "../util/format";
import { BnElement, componentStyles } from "./base";

export class BnConfidence extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: inline;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
    `,
  ];

  /** 0 to 1, as in the contract. */
  @property({ type: Number }) value: number | null = null;

  /** `text`: "95% confidence". `figure`: "95%", with the word for screen readers. */
  @property() variant: "text" | "figure" = "text";

  protected override render(): TemplateResult {
    const figure = formatConfidence(this.value, this.resolvedHass?.locale);
    const sentence = this.t("component.confidence.text", { value: figure });
    return this.variant === "figure"
      ? html`<span aria-hidden="true">${figure}</span><span class="sr-only">${sentence}</span>`
      : html`${sentence}`;
  }
}

defineElement("bn-confidence", BnConfidence);

declare global {
  interface HTMLElementTagNameMap {
    "bn-confidence": BnConfidence;
  }
}
