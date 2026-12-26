/**
 * Small DOM helpers shared by cards, editors and the strategy: events Home
 * Assistant listens for, safe element definition, card picker registration
 * and entity lookup for more-info dialogs.
 */
import type { CustomCardEntry, HomeAssistant } from "../types/ha";

/** Dispatch a bubbling, composed event, as Home Assistant's `fireEvent` does. */
export function fireEvent<T>(node: EventTarget, type: string, detail?: T): void {
  node.dispatchEvent(
    new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable: false }),
  );
}

/** Navigate inside the Home Assistant frontend without a page load. */
export function navigate(path: string): void {
  history.pushState(null, "", path);
  fireEvent(window, "location-changed", { replace: false });
}

/**
 * Define a custom element unless something already defined that name, so a
 * bundle that is also added by hand as a dashboard resource does not throw.
 */
export function defineElement(name: string, ctor: CustomElementConstructor): void {
  if (!customElements.get(name)) customElements.define(name, ctor);
}

export const DOCUMENTATION_URL = "https://github.com/whitesidest/birdnet-go-ha";

/** Add a card to the dashboard card picker (`window.customCards`), once. */
export function registerCustomCard(entry: Omit<CustomCardEntry, "preview" | "documentationURL"> & Partial<CustomCardEntry>): void {
  window.customCards = window.customCards ?? [];
  if (window.customCards.some((card) => card.type === entry.type)) return;
  window.customCards.push({ preview: true, documentationURL: DOCUMENTATION_URL, ...entry });
}

/**
 * The entity of this integration on `deviceId` whose translation key is
 * `translationKey` (an entity key of architecture.md §9), or `undefined`
 * when it is disabled or removed.
 */
export function findEntity(
  hass: HomeAssistant,
  deviceId: string | null | undefined,
  translationKey: string,
): string | undefined {
  if (!deviceId) return undefined;
  for (const entry of Object.values(hass.entities ?? {})) {
    if (
      entry.platform === "birdnet_go" &&
      entry.device_id === deviceId &&
      entry.translation_key === translationKey
    ) {
      return entry.entity_id;
    }
  }
  return undefined;
}

/** Open Home Assistant's more-info dialog for an entity. */
export function showMoreInfo(node: EventTarget, entityId: string): void {
  fireEvent(node, "hass-more-info", { entityId });
}
