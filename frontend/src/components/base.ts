/**
 * What every shared component starts from: the design tokens, the focus
 * ring, the reduced-motion rule, and a `hass` that falls back to the page's.
 *
 * Components are small Lit elements with a shadow root. A card passes data
 * as properties and sizes a component from outside with ordinary CSS on the
 * host, or with the `--bn-*` custom properties each component documents.
 */
import { LitElement, css } from "lit";
import { property } from "lit/decorators.js";
import { getMediaHass } from "../data/media";
import { localize, type LocalizeVars } from "../localize/localize";
import { tokens } from "../styles/tokens";
import type { HomeAssistant } from "../types/ha";

export const componentBase = css`
  :host {
    box-sizing: border-box;
  }
  :host([hidden]) {
    display: none !important;
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  :focus-visible {
    outline: 2px solid var(--bn-accent);
    outline-offset: 2px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      transition: none !important;
      animation: none !important;
    }
  }
`;

export const componentStyles = [tokens, componentBase];

export abstract class BnElement extends LitElement {
  /**
   * Home Assistant, for the locale, the clock format and signed media.
   * Optional inside a card: the base card registers the page's `hass`, and
   * components fall back to it.
   */
  @property({ attribute: false }) hass?: HomeAssistant;

  protected get resolvedHass(): HomeAssistant | undefined {
    return this.hass ?? getMediaHass();
  }

  protected t(key: string, vars?: LocalizeVars): string {
    return localize(this.resolvedHass, key, vars);
  }
}

/** Whether the viewer asked for reduced motion. */
export function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
