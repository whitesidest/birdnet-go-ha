/** The server card (architecture.md §18.6): registers the element and its picker entry. */
import { localize } from "../../localize/localize";
import { defineElement, registerCustomCard } from "../../util/dom";
import { BirdnetGoServerCard } from "./server-card";

export { BirdnetGoServerCard } from "./server-card";

defineElement("birdnet-go-server-card", BirdnetGoServerCard);
registerCustomCard({
  type: "birdnet-go-server-card",
  name: localize(undefined, "cards.server.name"),
  description: localize(undefined, "cards.server.description"),
});

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-server-card": BirdnetGoServerCard;
  }
}
