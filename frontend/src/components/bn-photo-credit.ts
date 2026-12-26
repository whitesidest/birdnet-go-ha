/**
 * `<bn-photo-credit>`: "Photo: {author}, {license}" under or beside a
 * species photo, with the license linked. Renders nothing (and hides itself)
 * when there is no credit to give.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import type { ImageCredit } from "../types/contract";
import { defineElement } from "../util/dom";
import { BnElement, componentStyles } from "./base";

/** Only http(s) links are ever rendered; anything else is shown as text. */
function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Whether a credit has anything to show. */
export function hasCredit(credit: ImageCredit | null | undefined): credit is ImageCredit {
  return Boolean(credit && (credit.author || credit.license || credit.provider));
}

export class BnPhotoCredit extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        overflow-wrap: anywhere;
      }
      :host([empty]) {
        display: none;
      }
      a {
        color: inherit;
        text-decoration: underline;
        text-decoration-color: color-mix(in oklab, currentColor 45%, transparent);
        text-underline-offset: 2px;
        border-radius: 2px;
      }
      a:hover {
        color: var(--bn-text);
        text-decoration-color: currentColor;
      }
    `,
  ];

  @property({ attribute: false }) credit: ImageCredit | null = null;

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("credit")) this.toggleAttribute("empty", !hasCredit(this.credit));
  }

  protected override render(): TemplateResult | typeof nothing {
    const credit = this.credit;
    if (!hasCredit(credit)) return nothing;
    // The author, or the provider when no author is known.
    const who = credit.author || (credit.license ? null : credit.provider);
    const url = safeUrl(credit.license_url);
    const license = credit.license
      ? url
        ? html`<a href=${url} target="_blank" rel="noopener noreferrer">${credit.license}</a>`
        : html`<span>${credit.license}</span>`
      : nothing;
    return html`${this.t("component.credit.photo")}
    ${who ?? nothing}${who && credit.license ? ", " : nothing}${license}`;
  }
}

defineElement("bn-photo-credit", BnPhotoCredit);

declare global {
  interface HTMLElementTagNameMap {
    "bn-photo-credit": BnPhotoCredit;
  }
}
