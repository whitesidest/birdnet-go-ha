/** The sources card (architecture.md §18.3): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoSourcesCard } from "./sources-card";

export { BirdnetGoSourcesCard } from "./sources-card";

defineElement("birdnet-go-sources-card", BirdnetGoSourcesCard);
registerCustomCard({
  type: "birdnet-go-sources-card",
  name: localize(undefined, "cards.sources.name"),
  description: localize(undefined, "cards.sources.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-sources-card": BirdnetGoSourcesCard;
  }
}
