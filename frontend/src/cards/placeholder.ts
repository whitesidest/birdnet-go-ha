/**
 * Placeholder cards. F1 registers one minimal card per card type so the
 * picker, the strategy and the demo page work before the real cards land.
 * Each card issue (F2 to F6) replaces its folder's `index.ts` and stops
 * importing this module; the last one deletes it.
 */
import { css, html, type TemplateResult } from "lit";
import { signedSrc } from "../data/media-directive";
import type { BaseCardConfig, CardKey, Snapshot } from "../types/contract";
import type { LovelaceCardEditor, LovelaceGridOptions } from "../types/ha";
import { defineElement, registerCustomCard } from "../util/dom";
import { localize } from "../localize/localize";
import { formatCount } from "../util/format";
import { formatRelative } from "../util/time";
import { BirdnetGoBaseCard } from "./base-card";

export function definePlaceholderCard(cardKey: CardKey, minColumns = 6): void {
  const tag = `birdnet-go-${cardKey}-card`;

  class PlaceholderCard extends BirdnetGoBaseCard<BaseCardConfig> {
    protected readonly cardKey = cardKey;

    static override styles = [
      ...BirdnetGoBaseCard.styles,
      css`
        .latest {
          display: flex;
          gap: 12px;
          align-items: center;
        }
        .latest img {
          width: 48px;
          height: 48px;
          flex: none;
          border-radius: var(--bn-radius-image);
          background: var(--bn-track);
          object-fit: cover;
        }
      `,
    ];

    static async getConfigElement(): Promise<LovelaceCardEditor> {
      const { createSchemaEditor } = await import("./base-editor");
      return createSchemaEditor(`${tag}-editor`, cardKey);
    }

    static getStubConfig(): BaseCardConfig {
      return { type: `custom:${tag}` as BaseCardConfig["type"] };
    }

    override getGridOptions(): LovelaceGridOptions {
      return { ...super.getGridOptions(), min_columns: minColumns };
    }

    protected renderContent(snapshot: Snapshot): TemplateResult {
      const locale = this.hass?.locale;
      const latest = snapshot.latest;
      return html`
        ${latest
          ? html`<div class="latest">
              <img alt="" src=${signedSrc(latest.species.image, this.hass)} />
              <div>
              <div class="bn-primary bn-wrap">
                ${this.localize("placeholder.latest", { name: latest.species.common_name })}
              </div>
              <div class="bn-caption bn-scientific bn-wrap">${latest.species.scientific_name}</div>
              <div class="bn-caption bn-secondary">${formatRelative(latest.detected_at, this.hass)}</div>
              </div>
            </div>`
          : ""}
        <div class="bn-body">
          ${this.localize("placeholder.summary", {
            detections: formatCount(snapshot.summary.detections_today, locale),
            species: formatCount(snapshot.summary.species_today, locale),
          })}
        </div>
        <div class="bn-caption bn-secondary">${this.localize("placeholder.coming_soon")}</div>
      `;
    }
  }

  defineElement(tag, PlaceholderCard);
  registerCustomCard({
    type: tag,
    name: localize(undefined, `cards.${cardKey}.name`),
    description: localize(undefined, `cards.${cardKey}.description`),
  });
}
