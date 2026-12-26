/** The detection card (architecture.md §18.1): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoDetectionCard } from "./detection-card";

export { BirdnetGoDetectionCard } from "./detection-card";

defineElement("birdnet-go-detection-card", BirdnetGoDetectionCard);
registerCustomCard({
  type: "birdnet-go-detection-card",
  name: localize(undefined, "cards.detection.name"),
  description: localize(undefined, "cards.detection.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-detection-card": BirdnetGoDetectionCard;
  }
}
