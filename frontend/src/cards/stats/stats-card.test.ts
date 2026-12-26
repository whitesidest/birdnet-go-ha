import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { BirdnetGoStatsCard, STATS_DEFAULTS } from "./stats-card";
import { defineHaStubs } from "../../demo/ha-stubs";
import { createMockHass, type DemoScenario } from "../../demo/mock-hass";
import type { BnStatTile } from "../../components/bn-stat-tile";
import type { Snapshot } from "../../types/contract";

defineHaStubs();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
  setup?: (hass: ReturnType<typeof createMockHass>) => void,
): Promise<BirdnetGoStatsCard> {
  const card = document.createElement("birdnet-go-stats-card");
  card.setConfig({ type: "custom:birdnet-go-stats-card", ...config });
  const hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
  setup?.(hass);
  card.hass = hass;
  document.body.append(card);
  mounted.push(card);
  await new Promise((r) => setTimeout(r, 20));
  await card.updateComplete;
  return card;
}

const root = (card: BirdnetGoStatsCard) => card.shadowRoot as ShadowRoot;
const tiles = (card: BirdnetGoStatsCard) => [...root(card).querySelectorAll<BnStatTile>("bn-stat-tile")];
const snapshotOf = (card: BirdnetGoStatsCard) => (card as unknown as { snapshot: Snapshot }).snapshot;
const patch = async (card: BirdnetGoStatsCard, change: (s: Snapshot) => Partial<Snapshot>) => {
  const state = (card as unknown as { storeState: object }).storeState;
  const s = snapshotOf(card);
  (card as unknown as { storeState: unknown }).storeState = { ...state, snapshot: { ...s, ...change(s) } };
  await card.updateComplete;
};

describe("birdnet-go-stats-card: registration and config", () => {
  it("is in the card picker and has an editor", async () => {
    expect(customElements.get("birdnet-go-stats-card")).toBe(BirdnetGoStatsCard);
    expect(window.customCards?.some((c) => c.type === "birdnet-go-stats-card")).toBe(true);
    const editor = await BirdnetGoStatsCard.getConfigElement();
    expect(editor.tagName.toLowerCase()).toBe("birdnet-go-stats-card-editor");
    const schema = (editor as unknown as { cardSchema(): { name: string }[] }).cardSchema();
    expect(schema.map((f) => f.name)).toEqual(["stats", "show_trend"]);
  });

  it("validates options", () => {
    const card = document.createElement("birdnet-go-stats-card");
    const base = { type: "custom:birdnet-go-stats-card" };
    expect(() => card.setConfig({ ...base, stats: "species_total" })).toThrow("stats must be a list");
    expect(() => card.setConfig({ ...base, stats: ["nope"] })).toThrow("stats must be a list");
    expect(() => card.setConfig({ ...base, show_trend: 1 })).toThrow("show_trend must be true or false");
    expect(() => card.setConfig({ ...base, stats: [], extra: true })).not.toThrow();
  });
});

describe("birdnet-go-stats-card: ready", () => {
  it("shows the default tiles with a 7-day trend and no title", async () => {
    const card = await mount();
    const s = snapshotOf(card);
    expect(card.viewState).toBe("ready");
    expect(root(card).querySelector(".bn-title")).toBeNull();
    expect(tiles(card).map((t) => t.dataset.stat)).toEqual(STATS_DEFAULTS.stats);
    expect(tiles(card).map((t) => t.value)).toEqual([
      s.summary.detections_today,
      s.summary.species_today,
      s.summary.new_species_today.length,
      s.summary.species_total,
    ]);
    expect(tiles(card).map((t) => t.label)).toContain("New species today");
    const line = tiles(card)[0]?.querySelector("polyline");
    expect(line?.getAttribute("points")?.split(" ")).toHaveLength(7);
    expect(root(card).querySelectorAll("tbody tr")).toHaveLength(7);
  });

  it("stars new species and names them", async () => {
    const card = await mount();
    const tile = tiles(card).find((t) => t.dataset.stat === "new_species_today") as BnStatTile;
    expect(tile.querySelector("[slot='icon']")).not.toBeNull();
    expect(tile.textContent).toContain("Ash-throated Flycatcher");
    await patch(card, (s) => ({ summary: { ...s.summary, new_species_today: [] } }));
    expect(tile.value).toBe(0);
    expect(tile.querySelector("[slot='icon']")).toBeNull();
  });

  it("honours the tile list and show_trend, and keeps null values", async () => {
    const card = await mount("ready", { stats: ["species_week", "detections_today"], show_trend: false });
    expect(tiles(card).map((t) => t.dataset.stat)).toEqual(["species_week", "detections_today"]);
    expect(root(card).querySelector("polyline")).toBeNull();
    expect(root(card).querySelector("table")).toBeNull();
    await patch(card, (s) => ({ summary: { ...s.summary, species_week: null } }));
    await tiles(card)[0]?.updateComplete;
    expect(tiles(card)[0]?.shadowRoot?.textContent).toContain("–");
  });

  it("opens more-info only for tiles whose hub sensor exists", async () => {
    const card = await mount("ready", {}, (hass) => {
      hass.entities = {
        "sensor.x": {
          entity_id: "sensor.x",
          platform: "birdnet_go",
          device_id: "demo-device-hub",
          translation_key: "species_today",
        },
      };
    });
    expect(tiles(card).map((t) => t.interactive)).toEqual([false, true, false, false]);
    const fired = vi.fn();
    card.addEventListener("hass-more-info", (ev) => fired((ev as CustomEvent).detail));
    tiles(card)[1]?.click();
    tiles(card)[0]?.click();
    expect(fired.mock.calls).toEqual([[{ entityId: "sensor.x" }]]);
  });
});

describe("birdnet-go-stats-card: states", () => {
  it("loading: one skeleton per configured tile", async () => {
    const card = await mount("loading", { stats: ["species_total", "species_week", "species_today"] });
    expect(root(card).querySelectorAll(".sk-tile")).toHaveLength(3);
    expect(tiles(card)).toHaveLength(0);
  });

  it("empty: zeros are values, not an empty state", async () => {
    const card = await mount("empty");
    expect(card.viewState).toBe("ready");
    expect(tiles(card).map((t) => t.value)).toEqual([0, 0, 0, 0]);
  });

  it("offline: the last numbers, dimmed under the notice", async () => {
    const card = await mount("offline");
    expect(card.viewState).toBe("offline");
    expect(root(card).textContent).toContain("BirdNET-Go is offline");
    expect(root(card).querySelector(".bn-stale[inert] bn-stat-tile")).not.toBeNull();
  });

  it("guest: counts are shown", async () => {
    const card = await mount("guest");
    expect(tiles(card)).toHaveLength(4);
  });

  it("error: a message and no tiles", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = await mount("error");
    expect(card.viewState).toBe("error");
    expect(tiles(card)).toHaveLength(0);
  });
});
