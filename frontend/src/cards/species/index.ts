/** The species card (architecture.md §18.2): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoSpeciesCard } from "./species-card";

export { BirdnetGoSpeciesCard } from "./species-card";
export { showSpeciesDialog } from "./dialog";

defineElement("birdnet-go-species-card", BirdnetGoSpeciesCard);
registerCustomCard({
  type: "birdnet-go-species-card",
  name: localize(undefined, "cards.species.name"),
  description: localize(undefined, "cards.species.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-species-card": BirdnetGoSpeciesCard;
  }
}
