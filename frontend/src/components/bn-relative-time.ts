/**
 * `<bn-relative-time>`: "2 minutes ago", kept current, with the absolute
 * date and time in its `title`. `format="time"` shows the clock time
 * instead ("9:35 AM"), for rows where the order already tells recency.
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import type { ISODateTime } from "../types/contract";
import { defineElement } from "../util/dom";
import { RelativeTimeController, formatDateTime, formatRelative, formatTime } from "../util/time";
import { BnElement, componentStyles } from "./base";

export class BnRelativeTime extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: inline;
      }
      :host([format="time"]) {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
    `,
  ];

  @property() datetime: ISODateTime | null = null;

  @property({ reflect: true }) format: "relative" | "time" = "relative";

  constructor() {
    super();
    // Re-render every 30 s so the text stays true (§15.6).
    new RelativeTimeController(this);
  }

  protected override render(): TemplateResult {
    const hass = this.resolvedHass;
    const text =
      this.format === "time"
        ? formatTime(this.datetime, hass)
        : formatRelative(this.datetime, hass);
    return html`<time datetime=${this.datetime ?? ""} title=${formatDateTime(this.datetime, hass)}
      >${text}</time
    >`;
  }
}

defineElement("bn-relative-time", BnRelativeTime);

declare global {
  interface HTMLElementTagNameMap {
    "bn-relative-time": BnRelativeTime;
  }
}
