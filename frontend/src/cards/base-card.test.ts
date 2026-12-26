import { afterEach, describe, expect, it, vi } from "vitest";
import { html } from "lit";
import { BirdnetGoBaseCard, CardConfigError } from "./base-card";
import type { BaseCardConfig, Snapshot } from "../types/contract";
import { createMockHass, type DemoScenario } from "../demo/mock-hass";
import { defineHaStubs } from "../demo/ha-stubs";
import "../index";

defineHaStubs();

class TestCard extends BirdnetGoBaseCard<BaseCardConfig & { rows?: number }> {
  protected readonly cardKey = "species";
  protected override defaults() {
    return { rows: 8 };
  }
  protected override validateConfig(config: { rows?: number }) {
    if (typeof config.rows !== "number" || config.rows < 0) throw new CardConfigError("rows must be 0 or more");
  }
  protected override isEmpty(s: Snapshot) {
    return s.species_today.length === 0;
  }
  protected renderContent(s: Snapshot) {
    return html`<p class="content">${s.species_today.length} species</p>`;
  }
}
customElements.define("test-birdnet-card", TestCard);

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

async function mount(scenario: DemoScenario, config: Record<string, unknown> = {}) {
  const card = document.createElement("test-birdnet-card") as TestCard;
  card.setConfig({ type: "custom:birdnet-go-species-card", ...config });
  card.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
  document.body.append(card);
  mounted.push(card);
  await new Promise((r) => setTimeout(r, 20));
  await card.updateComplete;
  return card;
}

const text = (card: HTMLElement) => card.shadowRoot?.textContent?.replace(/\s+/g, " ").trim() ?? "";

describe("BirdnetGoBaseCard", () => {
  it("validates config and merges defaults", () => {
    const card = document.createElement("test-birdnet-card") as TestCard;
    expect(() => card.setConfig(null)).toThrow();
    expect(() => card.setConfig({ type: "x", rows: -1 })).toThrow("rows must be 0 or more");
    expect(() => card.setConfig({ type: "x", entry_id: 5 })).toThrow("entry_id");
    expect(() => card.setConfig({ type: "x", unknown_key: true })).not.toThrow();
    expect(card.getGridOptions()).toEqual({ columns: 12, min_columns: 6, rows: "auto" });
  });

  it("renders content when ready, with the default heading", async () => {
    const card = await mount("ready");
    expect(card.viewState).toBe("ready");
    expect(text(card)).toContain("Species");
    expect(text(card)).toContain("8 species");
  });

  it("hides the heading for an empty title", async () => {
    const card = await mount("ready", { title: "" });
    expect(card.shadowRoot?.querySelector(".bn-title")).toBeNull();
  });

  it("shows a skeleton while loading", async () => {
    const card = await mount("loading");
    expect(card.viewState).toBe("loading");
    expect(card.shadowRoot?.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  it("shows the empty line", async () => {
    const card = await mount("empty");
    expect(card.viewState).toBe("empty");
    expect(text(card)).toContain("Nothing to show yet.");
  });

  it("dims stale content under the offline notice", async () => {
    const card = await mount("offline");
    expect(card.viewState).toBe("offline");
    expect(text(card)).toContain("BirdNET-Go is offline");
    expect(text(card)).toContain("Last update 12 minutes ago");
    expect(card.shadowRoot?.querySelector(".bn-stale .content")).not.toBeNull();
  });

  it("shows error copy and an action instead of content", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = await mount("error");
    expect(card.viewState).toBe("error");
    expect(text(card)).toContain("Something went wrong loading BirdNET-Go data.");
    expect(text(card)).toContain("Try again");
    expect(card.shadowRoot?.querySelector(".content")).toBeNull();
  });

  it("explains a missing integration (backend without the WebSocket API)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const hass = createMockHass({ scenario: "error", errorCode: "unknown_command" });
    const card = document.createElement("test-birdnet-card") as TestCard;
    card.setConfig({ type: "custom:birdnet-go-species-card", entry_id: "missing-backend" });
    card.hass = hass;
    document.body.append(card);
    mounted.push(card);
    await new Promise((r) => setTimeout(r, 20));
    await card.updateComplete;
    expect(text(card)).toContain("not installed or needs an update");
    expect(text(card)).toContain("Open integration");
  });

  it("guest mode renders content", async () => {
    const card = await mount("guest");
    expect(card.viewState).toBe("ready");
  });
});

describe("registration", () => {
  it("registers every card in the picker and defines the elements", () => {
    const types = (window.customCards ?? []).map((c) => c.type);
    for (const key of ["detection", "species", "sources", "activity", "stats", "server"]) {
      expect(types).toContain(`birdnet-go-${key}-card`);
      expect(customElements.get(`birdnet-go-${key}-card`)).toBeTruthy();
    }
    expect(customElements.get("ll-strategy-view-birdnet-go")).toBeTruthy();
    expect(customElements.get("ll-strategy-dashboard-birdnet-go")).toBeTruthy();
    for (const entry of window.customCards ?? []) {
      expect(entry.preview).toBe(true);
      expect(entry.name).not.toMatch(/^cards\./);
    }
  });

  it("placeholder cards provide an editor and a stub config", async () => {
    const ctor = customElements.get("birdnet-go-stats-card") as unknown as {
      getConfigElement(): Promise<HTMLElement>;
      getStubConfig(): unknown;
    };
    expect(ctor.getStubConfig()).toEqual({ type: "custom:birdnet-go-stats-card" });
    const editor = await ctor.getConfigElement();
    expect(editor.tagName.toLowerCase()).toBe("birdnet-go-stats-card-editor");
  });
});
