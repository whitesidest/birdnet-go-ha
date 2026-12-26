/**
 * Minimal stand-ins for the Home Assistant elements the cards render, for
 * the demo page and tests. Defined only when Home Assistant is absent.
 */
import { LitElement, css, html } from "lit";
import { defineElement } from "../util/dom";

class DemoHaCard extends LitElement {
  static override styles = css`
    :host {
      display: block;
      background: var(--ha-card-background, var(--card-background-color, #fff));
      border-radius: var(--ha-card-border-radius, 12px);
      border: 1px solid var(--ha-card-border-color, var(--divider-color, #e0e0e0));
      color: var(--primary-text-color);
      font-family: var(--paper-font-body1_-_font-family, system-ui, sans-serif);
    }
  `;
  protected override render() {
    return html`<slot></slot>`;
  }
}

export function defineHaStubs(): void {
  defineElement("ha-card", DemoHaCard);
}
