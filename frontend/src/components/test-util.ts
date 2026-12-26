/** Helpers for component and card tests. */
import type { LitElement } from "lit";
import { setMediaHass } from "../data/media";
import { createMockHass } from "../demo/mock-hass";
import type { HomeAssistant } from "../types/ha";

const mounted: HTMLElement[] = [];

/** A mocked `hass` in English with a 12-hour clock, registered as the page's. */
export function testHass(overrides: Partial<HomeAssistant["locale"]> = {}): HomeAssistant {
  const hass = createMockHass({ scenario: "ready", snapshotDelayMs: 0, liveIntervalMs: 0 });
  hass.locale = { ...hass.locale, language: "en", time_format: "12", ...overrides };
  setMediaHass(hass);
  return hass;
}

/** Create an element, set properties, attach it and wait for its first render. */
export async function mount<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  attrs: Record<string, string> = {},
): Promise<HTMLElementTagNameMap[K]> {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  Object.assign(el, props);
  document.body.append(el);
  mounted.push(el);
  await (el as unknown as LitElement).updateComplete;
  return el;
}

/** Remove everything `mount` attached. Call from `afterEach`. */
export function unmountAll(): void {
  for (const el of mounted.splice(0)) el.remove();
}

/** The rendered text of an element's shadow root, whitespace collapsed. */
export function shadowText(el: Element): string {
  return el.shadowRoot?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
