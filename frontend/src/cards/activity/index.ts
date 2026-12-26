/** The activity card (architecture.md §18.4): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoActivityCard } from "./activity-card";

export { BirdnetGoActivityCard } from "./activity-card";

defineElement("birdnet-go-activity-card", BirdnetGoActivityCard);
registerCustomCard({
  type: "birdnet-go-activity-card",
  name: localize(undefined, "cards.activity.name"),
  description: localize(undefined, "cards.activity.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-activity-card": BirdnetGoActivityCard;
  }
}
