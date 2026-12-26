/**
 * Entry point of birdnet-go-cards.js: registers every card, editor loader
 * and strategy. Home Assistant loads this module on every page
 * (frontend.py adds it with `add_extra_js_url`).
 *
 * Each import below is one folder owned by one issue (architecture.md
 * §19.2); this file does not change when a card is implemented.
 */
import "./cards/detection/index";
import "./cards/species/index";
import "./cards/sources/index";
import "./cards/activity/index";
import "./cards/stats/index";
import "./cards/server/index";
import "./strategy/index";

declare const __BIRDNET_GO_CARDS_VERSION__: string;

console.info(
  `%c BirdNET-Go cards %c ${__BIRDNET_GO_CARDS_VERSION__} `,
  "background: #2b6f99; color: #fff; border-radius: 3px 0 0 3px; padding: 1px 4px",
  "background: #e8eef3; color: #2b6f99; border-radius: 0 3px 3px 0; padding: 1px 4px",
);
