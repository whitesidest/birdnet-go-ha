/**
 * `<bn-species-name>`: a common name over its scientific name in italics,
 * the way a field guide prints it. Neither line is ever truncated.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import type { Species } from "../types/contract";
import { defineElement } from "../util/dom";
import { BnElement, componentStyles } from "./base";

export class BnSpeciesName extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .common {
        margin: 0;
        color: var(--bn-text);
        font-size: 16px;
        line-height: 22px;
        font-weight: 400;
        overflow-wrap: anywhere;
      }
      .scientific {
        margin: 0;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-style: italic;
        overflow-wrap: anywhere;
      }
      :host([size="hero"]) .common {
        font-size: var(--bn-hero-size, 22px);
        line-height: var(--bn-hero-line, 28px);
        font-weight: 500;
        text-wrap: balance;
      }
      :host([size="hero"]) .scientific {
        margin-top: 2px;
        font-size: 14px;
        line-height: 20px;
      }
    `,
  ];

  @property({ attribute: false }) species?: Pick<Species, "common_name" | "scientific_name">;

  /** `hero` for the detection card and the dialog, `row` for lists. */
  @property({ reflect: true }) size: "hero" | "row" = "row";

  /** Makes the common name a heading of this level for assistive tech. */
  @property({ type: Number, attribute: "heading-level" }) headingLevel?: number;

  /** Leave out the scientific name (very narrow rows). */
  @property({ type: Boolean, attribute: "hide-scientific" }) hideScientific = false;

  protected override render(): TemplateResult | typeof nothing {
    const species = this.species;
    if (!species) return nothing;
    // Scientific names are Latin whatever the page language; saying so lets
    // screen readers and hyphenation treat them correctly.
    return html`
      <div
        class="common"
        part="common"
        role=${this.headingLevel ? "heading" : nothing}
        aria-level=${this.headingLevel ?? nothing}
      >
        ${species.common_name}
      </div>
      ${this.hideScientific || !species.scientific_name
        ? nothing
        : html`<div class="scientific" part="scientific" lang="la" translate="no">
            ${species.scientific_name}
          </div>`}
    `;
  }
}

defineElement("bn-species-name", BnSpeciesName);

declare global {
  interface HTMLElementTagNameMap {
    "bn-species-name": BnSpeciesName;
  }
}
