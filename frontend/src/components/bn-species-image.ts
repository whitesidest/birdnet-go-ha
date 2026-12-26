/**
 * `<bn-species-image>`: a species photo through the signed media proxy,
 * with the bird glyph while it loads, when it fails and when `path` is
 * `null` (images switched off). See README.md.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { signedSrc, type MediaState, type MediaStateDetail } from "../data/media-directive";
import type { MediaPath } from "../types/contract";
import { defineElement } from "../util/dom";
import { birdGlyph } from "./art";
import { BnElement, componentStyles } from "./base";

export class BnSpeciesImage extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        flex: none;
        width: var(--bn-image-size, 40px);
        aspect-ratio: var(--bn-image-ratio, 1);
      }
      .frame {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        border-radius: var(--bn-radius-image);
        background: var(--bn-track);
      }
      .glyph {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        color: color-mix(in oklab, var(--bn-text-2) 50%, var(--bn-surface));
        transition: opacity var(--bn-duration) ease-out;
      }
      .glyph svg {
        width: min(58%, 76px);
        height: auto;
      }
      img {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        object-position: var(--bn-image-position, center);
        opacity: 0;
        transition: opacity var(--bn-duration) ease-out;
      }
      .frame[data-state="loaded"] img {
        opacity: 1;
      }
      .frame[data-state="loaded"] .glyph {
        opacity: 0;
      }
    `,
  ];

  /** `Species.image`, or `null` to show the placeholder only. */
  @property({ attribute: false }) path: MediaPath | null = null;

  /** Alternative text. Leave empty when the species name is beside the photo. */
  @property() alt = "";

  /** `eager` for a photo that is certainly on screen (the hero). */
  @property() loading: "lazy" | "eager" = "lazy";

  @state() private mediaState: MediaState | "off" = "off";

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("path")) this.mediaState = this.path ? "loading" : "off";
  }

  private readonly onMediaState = (ev: CustomEvent<MediaStateDetail>): void => {
    this.mediaState = ev.detail.state;
  };

  protected override render(): TemplateResult {
    const loaded = this.mediaState === "loaded";
    return html`
      <div class="frame" data-state=${this.mediaState}>
        <span
          class="glyph"
          role=${!loaded && this.alt ? "img" : nothing}
          aria-label=${!loaded && this.alt ? this.alt : nothing}
          >${birdGlyph()}</span
        >
        ${this.path
          ? html`<img
              alt=${this.alt}
              loading=${this.loading}
              decoding="async"
              draggable="false"
              src=${signedSrc(this.path, this.hass)}
              @bn-media-state=${this.onMediaState}
            />`
          : nothing}
      </div>
    `;
  }
}

defineElement("bn-species-image", BnSpeciesImage);

declare global {
  interface HTMLElementTagNameMap {
    "bn-species-image": BnSpeciesImage;
  }
}
