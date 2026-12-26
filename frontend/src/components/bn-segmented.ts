/**
 * `<bn-segmented>`: the two- or three-way toggle used for period and view.
 * A radio group: one tab stop, arrow keys move and select. Fires
 * `value-changed` with `detail.value`.
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement, fireEvent } from "../util/dom";
import { BnElement, componentStyles } from "./base";

export interface SegmentedOption {
  value: string;
  label: string;
  /** Spoken instead of `label` when the label is abbreviated ("All"). */
  ariaLabel?: string;
}

export class BnSegmented extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: inline-flex;
        max-width: 100%;
      }
      .group {
        display: inline-flex;
        max-width: 100%;
        padding: 2px;
        border-radius: 8px;
        background: var(--bn-track);
      }
      button {
        position: relative;
        min-width: 44px;
        min-height: 28px;
        padding: 4px 12px;
        border: none;
        border-radius: 6px;
        background: none;
        color: var(--bn-text-2);
        font: inherit;
        font-size: 14px;
        line-height: 20px;
        cursor: pointer;
        overflow-wrap: anywhere;
      }
      /* The control is 32 px tall; the target is 44 px (§17.4 rule 7). */
      button::before {
        content: "";
        position: absolute;
        inset: -8px 0;
      }
      button:hover {
        color: var(--bn-text);
      }
      button[aria-checked="true"] {
        background: var(--bn-surface);
        color: var(--bn-text);
        font-weight: 500;
      }
      :host([disabled]) button {
        cursor: default;
        opacity: 0.6;
      }
    `,
  ];

  @property({ attribute: false }) options: SegmentedOption[] = [];

  @property() value = "";

  /** Accessible name of the group, e.g. "Period". */
  @property() label = "";

  @property({ type: Boolean, reflect: true }) disabled = false;

  private select(value: string, focus = false): void {
    if (this.disabled || value === this.value) return;
    this.value = value;
    fireEvent(this, "value-changed", { value });
    if (focus) {
      void this.updateComplete.then(() =>
        this.renderRoot.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(),
      );
    }
  }

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    const count = this.options.length;
    if (!count) return;
    const index = Math.max(
      0,
      this.options.findIndex((o) => o.value === this.value),
    );
    const rtl = getComputedStyle(this).direction === "rtl";
    let next = index;
    switch (ev.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = index + (ev.key === "ArrowRight" && rtl ? -1 : 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = index + (ev.key === "ArrowLeft" && rtl ? 1 : -1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = count - 1;
        break;
      default:
        return;
    }
    ev.preventDefault();
    const option = this.options[(next + count) % count];
    if (option) this.select(option.value, true);
  };

  protected override render(): TemplateResult {
    const hasSelection = this.options.some((o) => o.value === this.value);
    return html`<div class="group" role="radiogroup" aria-label=${this.label} @keydown=${this.onKeydown}>
      ${this.options.map(
        (option, i) =>
          html`<button
            type="button"
            role="radio"
            aria-checked=${option.value === this.value ? "true" : "false"}
            aria-label=${option.ariaLabel ?? option.label}
            tabindex=${option.value === this.value || (!hasSelection && i === 0) ? "0" : "-1"}
            ?disabled=${this.disabled}
            @click=${() => this.select(option.value)}
          >
            ${option.label}
          </button>`,
      )}
    </div>`;
  }
}

defineElement("bn-segmented", BnSegmented);

declare global {
  interface HTMLElementTagNameMap {
    "bn-segmented": BnSegmented;
  }
}
