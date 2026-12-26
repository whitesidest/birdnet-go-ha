/**
 * `<bn-level-meter>`: a microphone's live level (architecture.md §18.3). A
 * `bn-meter` that eases between values, turns to the error colour with the
 * word "Clipping" when the input clips, and says "Level unavailable" over
 * an empty track when the audio stream is down.
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { formatCount } from "../util/format";
import { BnElement, componentStyles } from "./base";
import "./bn-meter";

export class BnLevelMeter extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      bn-meter {
        --bn-meter-figure-width: var(--bn-level-figure-width, 3ch);
      }
    `,
  ];

  /** Peak level, 0 to 100. */
  @property({ type: Number }) level: number | null = null;

  @property({ type: Boolean }) clipping = false;

  /** The audio stream is down: empty track and "Level unavailable". */
  @property({ type: Boolean }) unavailable = false;

  /** Track only, no figure (the compact sources row). */
  @property({ type: Boolean }) compact = false;

  /** Accessible name. Default: "Sound level". */
  @property() label = "";

  protected override render(): TemplateResult {
    const unavailable = this.unavailable || this.level == null;
    const clipping = this.clipping && !unavailable;
    const figure = this.compact
      ? undefined
      : unavailable
        ? this.t("component.level.unavailable")
        : clipping
          ? this.t("component.level.clipping")
          : formatCount(this.level, this.resolvedHass?.locale);
    return html`<bn-meter
      live
      .hass=${this.hass}
      .value=${unavailable ? null : this.level}
      .tone=${clipping ? "bad" : "accent"}
      .label=${this.label || this.t("component.level.label")}
      .figure=${figure}
      ?muted=${unavailable}
    ></bn-meter>`;
  }
}

defineElement("bn-level-meter", BnLevelMeter);

declare global {
  interface HTMLElementTagNameMap {
    "bn-level-meter": BnLevelMeter;
  }
}
