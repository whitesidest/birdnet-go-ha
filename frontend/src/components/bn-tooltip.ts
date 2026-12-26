/**
 * `<bn-tooltip>`: the one tooltip, for hover and keyboard focus alike.
 *
 * Declarative: put it inside the element it describes (or set `anchor`). It
 * opens when that element is hovered with a mouse or focused with the
 * keyboard, and closes on leave, blur, Escape and scroll.
 *
 *   <button aria-label="Tuesday: 199 detections">
 *     …<bn-tooltip text="Tuesday: 199 detections"></bn-tooltip>
 *   </button>
 *
 * Imperative, for charts with many marks and one tooltip: set `manual` and
 * call `show(markElement, text)` / `hide()` from the chart's own pointer
 * and focus handling.
 *
 * The tooltip is drawn in the top layer (Popover API, where supported), so
 * a card's `overflow: hidden` never clips it. It is hidden from assistive
 * tech: a tooltip is never the only way to read a value (§17.4), so the
 * anchor carries the same text in its `aria-label`.
 */
import { css, html, type PropertyValues, type TemplateResult } from "lit";
import { property, query } from "lit/decorators.js";
import { defineElement } from "../util/dom";
import { BnElement, componentStyles } from "./base";

/** Hovering must rest this long before the tooltip opens. Focus is immediate. */
export const TOOLTIP_HOVER_DELAY_MS = 250;
const GAP = 6;
const MARGIN = 8;

export class BnTooltip extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: contents;
      }
      .tip {
        position: fixed;
        inset: auto;
        z-index: 10;
        margin: 0;
        padding: 6px 8px;
        border: none;
        border-radius: 6px;
        max-width: min(240px, calc(100vw - 16px));
        background: var(--bn-text);
        color: var(--bn-surface);
        font-size: 12px;
        line-height: 16px;
        font-weight: 400;
        font-style: normal;
        text-align: start;
        white-space: pre-line;
        overflow-wrap: anywhere;
        pointer-events: none;
      }
      .tip:not([data-open]) {
        display: none;
      }
    `,
  ];

  /** The tooltip text. Slotted content replaces it. */
  @property() text = "";

  /** The element described. Default: the parent element. */
  @property({ attribute: false }) anchor?: Element | null;

  @property() placement: "top" | "bottom" = "top";

  /** Attach no listeners; the owner calls `show()` and `hide()`. */
  @property({ type: Boolean }) manual = false;

  @property({ type: Boolean, reflect: true }) open = false;

  @query(".tip") private tip?: HTMLElement;

  private bound?: Element;
  private target?: Element | DOMRect;
  private hoverTimer: ReturnType<typeof setTimeout> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.bind();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unbind();
    this.hide();
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("anchor") || changed.has("manual")) this.bind();
  }

  private bind(): void {
    const next = this.manual ? undefined : (this.anchor ?? this.parentElement ?? undefined);
    if (next === this.bound) return;
    this.unbind();
    if (!next || !this.isConnected) return;
    this.bound = next;
    next.addEventListener("pointerenter", this.onPointerEnter);
    next.addEventListener("pointerleave", this.onLeave);
    next.addEventListener("pointerdown", this.onLeave);
    next.addEventListener("focusin", this.onFocus);
    next.addEventListener("focusout", this.onLeave);
    next.addEventListener("keydown", this.onKeydown);
  }

  private unbind(): void {
    const bound = this.bound;
    if (!bound) return;
    bound.removeEventListener("pointerenter", this.onPointerEnter);
    bound.removeEventListener("pointerleave", this.onLeave);
    bound.removeEventListener("pointerdown", this.onLeave);
    bound.removeEventListener("focusin", this.onFocus);
    bound.removeEventListener("focusout", this.onLeave);
    bound.removeEventListener("keydown", this.onKeydown);
    this.bound = undefined;
  }

  private readonly onPointerEnter = (ev: Event): void => {
    // Touch has no hover; a touch tooltip would only get in the finger's way.
    if ((ev as PointerEvent).pointerType === "touch") return;
    clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.show(), TOOLTIP_HOVER_DELAY_MS);
  };

  private readonly onFocus = (ev: Event): void => {
    const el = ev.target as Element | null;
    let keyboard = true;
    try {
      keyboard = el?.matches?.(":focus-visible") ?? true;
    } catch {
      keyboard = true;
    }
    if (keyboard) this.show();
  };

  private readonly onLeave = (): void => {
    this.hide();
  };

  private readonly onKeydown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === "Escape") this.hide();
  };

  private readonly onScroll = (): void => {
    this.hide();
  };

  /** Open beside `target` (default: the anchor), optionally with new text. */
  show(target?: Element | DOMRect, text?: string): void {
    clearTimeout(this.hoverTimer);
    if (text !== undefined) this.text = text;
    this.target = target ?? this.bound ?? this.anchor ?? this.parentElement ?? undefined;
    if (!this.target) return;
    const wasOpen = this.open;
    this.open = true;
    if (!wasOpen) window.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
    void this.updateComplete.then(() => this.place());
  }

  hide(): void {
    clearTimeout(this.hoverTimer);
    if (!this.open) return;
    this.open = false;
    window.removeEventListener("scroll", this.onScroll, { capture: true });
    const tip = this.tip;
    if (tip) {
      try {
        if (tip.matches(":popover-open")) tip.hidePopover();
      } catch {
        // No Popover API: the element is hidden by its data-open attribute.
      }
    }
  }

  private place(): void {
    const tip = this.tip;
    const target = this.target;
    if (!tip || !target || !this.open) return;
    try {
      if (!tip.matches(":popover-open")) tip.showPopover();
    } catch {
      // No Popover API: position: fixed still places it, inside the card.
    }
    const rect = target instanceof Element ? target.getBoundingClientRect() : target;
    const size = tip.getBoundingClientRect();
    const viewWidth = document.documentElement.clientWidth || window.innerWidth;
    const viewHeight = document.documentElement.clientHeight || window.innerHeight;
    const left = Math.min(
      Math.max(MARGIN, rect.left + rect.width / 2 - size.width / 2),
      Math.max(MARGIN, viewWidth - size.width - MARGIN),
    );
    const above = rect.top - size.height - GAP;
    const below = rect.bottom + GAP;
    const fitsAbove = above >= MARGIN;
    const fitsBelow = below + size.height <= viewHeight - MARGIN;
    const top = this.placement === "bottom" ? (fitsBelow || !fitsAbove ? below : above) : fitsAbove || !fitsBelow ? above : below;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(Math.max(MARGIN, top))}px`;
  }

  protected override render(): TemplateResult {
    // No whitespace inside the box: it keeps line breaks (white-space: pre-line).
    return html`<div class="tip" part="tip" popover="manual" aria-hidden="true" ?data-open=${this.open}
      ><slot>${this.text}</slot></div
    >`;
  }
}

defineElement("bn-tooltip", BnTooltip);

declare global {
  interface HTMLElementTagNameMap {
    "bn-tooltip": BnTooltip;
  }
}
