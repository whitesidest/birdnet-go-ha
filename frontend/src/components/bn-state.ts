/**
 * `<bn-state>`: the empty, error and notice templates of architecture.md
 * §17.6, for a card's data area or a part of it (a dialog section that
 * failed to load).
 *
 * - `empty`: the quiet-bird drawing, a heading and one or two sentences
 *   saying what is missing and what will fill it. `compact` drops the
 *   drawing for small areas.
 * - `error`: an error icon and one sentence with the cause.
 * - `notice`: a warning icon and a line, for content that is shown but
 *   limited or stale.
 *
 * Put the single action (a `bn-button`-styled button or link) in the
 * default slot. Text is left-aligned and at most 60 characters wide.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { quietBirdArt } from "./art";
import { BnElement, componentStyles } from "./base";
import { icon, mdiAlert, mdiAlertCircleOutline } from "./icons";

export type StateKind = "empty" | "error" | "notice";

export class BnState extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        color: var(--bn-text);
        font-size: 14px;
        line-height: 20px;
      }
      .state {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        max-width: 60ch;
      }
      .heading,
      .message {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .heading {
        font-size: 16px;
        line-height: 22px;
        font-weight: 500;
      }
      .message {
        color: var(--bn-text-2);
      }
      .text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      /* Empty: the drawing above the words. */
      .art {
        display: block;
        max-width: 100%;
        margin-bottom: 4px;
        color: var(--bn-text-2);
      }
      .art .floor {
        color: color-mix(in oklab, var(--bn-text-2) 45%, var(--bn-surface));
      }
      .art svg {
        display: block;
        max-width: 100%;
        height: auto;
      }

      /* Error and notice: an icon, then the words. */
      :host([kind="error"]) .state > .bn-icon {
        color: var(--bn-bad);
      }
      :host([kind="error"]) .heading {
        font-size: 14px;
        line-height: 20px;
        font-weight: 400;
      }
      :host([kind="notice"]) .state {
        flex-direction: row;
        flex-wrap: wrap;
        align-items: flex-start;
      }
      :host([kind="notice"]) .state > .bn-icon {
        color: var(--bn-warn);
        --mdc-icon-size: 20px;
      }
      :host([kind="notice"]) .text {
        flex: 1 1 12ch;
      }
      :host([kind="notice"]) .heading {
        font-size: 14px;
        line-height: 20px;
        font-weight: 400;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      /* Buttons have 12 px of inner padding; pull them back to the text edge. */
      .actions ::slotted(*) {
        margin-inline-start: -12px;
      }
      :host([kind="notice"]) .actions {
        flex-basis: 100%;
        padding-inline-start: 28px;
      }
    `,
  ];

  @property({ reflect: true }) kind: StateKind = "empty";

  /** The headline: what is missing, or what went wrong. */
  @property() heading = "";

  /** A sentence under the headline: what will fill the space, or the fix. */
  @property() message = "";

  /** Leave out the drawing of the `empty` kind. */
  @property({ type: Boolean, reflect: true }) compact = false;

  protected override render(): TemplateResult {
    const kind = this.kind;
    const lead =
      kind === "empty"
        ? this.compact
          ? nothing
          : html`<span class="art">${quietBirdArt()}</span>`
        : icon(kind === "error" ? mdiAlertCircleOutline : mdiAlert);
    return html`
      <div class="state" role=${kind === "error" ? "alert" : kind === "notice" ? "status" : nothing}>
        ${lead}
        <div class="text">
          ${this.heading ? html`<p class="heading">${this.heading}</p>` : nothing}
          ${this.message ? html`<p class="message">${this.message}</p>` : nothing}
        </div>
        <div class="actions"><slot></slot></div>
      </div>
    `;
  }
}

defineElement("bn-state", BnState);

declare global {
  interface HTMLElementTagNameMap {
    "bn-state": BnState;
  }
}
