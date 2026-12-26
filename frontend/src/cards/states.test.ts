/**
 * Every card in every demo state (architecture.md §17.6): the state the card
 * reports, and that it renders something readable in it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import "../index";
import { tick, unmountAll } from "../components/test-util";
import { defineHaStubs } from "../demo/ha-stubs";
import { createMockHass, type DemoScenario } from "../demo/mock-hass";
import type { LovelaceCard } from "../types/ha";
import type { CardViewState } from "./base-card";

defineHaStubs();

const CARDS = ["detection", "species", "sources", "activity", "stats", "server"] as const;

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  unmountAll();
});

async function mountCard(key: string, scenario: DemoScenario) {
  const tag = `birdnet-go-${key}-card`;
  const card = document.createElement(tag) as LovelaceCard & { viewState: CardViewState; updateComplete: Promise<boolean> };
  card.setConfig({ type: `custom:${tag}` });
  card.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
  document.body.append(card);
  mounted.push(card);
  await tick(20);
  await card.updateComplete;
  return card;
}

describe.each(CARDS)("%s card", (key) => {
  it("shows a busy skeleton while loading", async () => {
    const card = await mountCard(key, "loading");
    expect(card.viewState).toBe("loading");
    expect(card.shadowRoot?.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  it("shows the error with a retry action", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = await mountCard(key, "error");
    expect(card.viewState).toBe("error");
    expect(card.shadowRoot?.querySelector("[role='alert'] button")).not.toBeNull();
  });

  // The server card reports the outage in its own status line.
  it.skipIf(key === "server")("shows the offline notice over the last data", async () => {
    const card = await mountCard(key, "offline");
    expect(card.viewState).toBe("offline");
    expect(card.shadowRoot?.querySelector(".bn-notice")).not.toBeNull();
    expect(card.shadowRoot?.querySelector(".bn-stale[inert]")).not.toBeNull();
  });

  it.each(["ready", "empty", "guest"] as const)("renders content when %s", async (scenario) => {
    const card = await mountCard(key, scenario);
    expect(["ready", "empty"]).toContain(card.viewState);
    expect(card.shadowRoot?.querySelector(".bn-content")?.childElementCount).toBeGreaterThan(0);
  });

  it("takes a custom heading", async () => {
    const card = await mountCard(key, "ready");
    card.setConfig({ type: `custom:birdnet-go-${key}-card`, title: "My birds" });
    await card.updateComplete;
    expect(card.shadowRoot?.querySelector(".bn-title")?.textContent?.trim()).toBe("My birds");
  });

  it("reports a sensible size and stub config", async () => {
    const card = await mountCard(key, "ready");
    expect(card.getCardSize?.()).toBeGreaterThan(0);
    expect(card.getGridOptions?.().columns).toBeDefined();
    const ctor = card.constructor as unknown as { getStubConfig(): { type: string } };
    expect(ctor.getStubConfig().type).toBe(`custom:birdnet-go-${key}-card`);
  });
});
