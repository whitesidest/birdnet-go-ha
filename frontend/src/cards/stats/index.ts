/** The stats card (architecture.md §18.5): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoStatsCard } from "./stats-card";

export { BirdnetGoStatsCard } from "./stats-card";

defineElement("birdnet-go-stats-card", BirdnetGoStatsCard);
registerCustomCard({
  type: "birdnet-go-stats-card",
  name: localize(undefined, "cards.stats.name"),
  description: localize(undefined, "cards.stats.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-stats-card": BirdnetGoStatsCard;
  }
}
