/**
 * `<bn-badge>`: an icon and a word on the accent wash. `kind` picks the
 * icon and the default word: `new` (a species heard for the first time
 * ever), `year` (first time this year) and `season` (first time this
 * season). The word is always there; the badge never relies on its colour.
 */
import { css, html, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { BnElement, componentStyles } from "./base";
import { icon, mdiCalendar, mdiLeaf, mdiStar } from "./icons";

export type BadgeKind = "new" | "year" | "season";

const ICONS: Record<BadgeKind, string> = { new: mdiStar, year: mdiCalendar, season: mdiLeaf };

export class BnBadge extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: inline-flex;
        flex: none;
        vertical-align: middle;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-height: 24px;
        padding: 2px 8px 2px 6px;
        border-radius: 6px;
        background: var(--bn-accent-wash);
        color: var(--bn-text);
        font-size: 12px;
        line-height: 16px;
        font-weight: 500;
        white-space: nowrap;
      }
      .bn-icon {
        color: var(--bn-accent);
        --mdc-icon-size: 14px;
      }
    `,
  ];

  @property() kind: BadgeKind = "new";

  /** The word shown. Default: "New", "New this year" or "New this season". */
  @property() label = "";

  /** An icon path that replaces the one `kind` gives. */
  @property({ attribute: false }) iconPath?: string;

  protected override render(): TemplateResult {
    const kind: BadgeKind = this.kind in ICONS ? this.kind : "new";
    return html`<span class="badge" part="badge">
      ${icon(this.iconPath ?? ICONS[kind])}
      <span>${this.label || this.t(`component.badge.${kind}`)}</span>
    </span>`;
  }
}

defineElement("bn-badge", BnBadge);

declare global {
  interface HTMLElementTagNameMap {
    "bn-badge": BnBadge;
  }
}
