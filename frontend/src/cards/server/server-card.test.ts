import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { BirdnetGoServerCard, humanDuration } from "./server-card";
import { defineHaStubs } from "../../demo/ha-stubs";
import { createMockHass, type DemoScenario } from "../../demo/mock-hass";
import type { BnMeter } from "../../components/bn-meter";
import type { ServerStatus, Snapshot } from "../../types/contract";

defineHaStubs();

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
): Promise<BirdnetGoServerCard> {
  const card = document.createElement("birdnet-go-server-card");
  card.setConfig({ type: "custom:birdnet-go-server-card", ...config });
  card.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
  document.body.append(card);
  mounted.push(card);
  await new Promise((r) => setTimeout(r, 20));
  await card.updateComplete;
  return card;
}

const root = (card: BirdnetGoServerCard) => card.shadowRoot as ShadowRoot;
const text = (card: BirdnetGoServerCard) => root(card).textContent?.replace(/\s+/g, " ").trim() ?? "";
const status = (card: BirdnetGoServerCard) => root(card).querySelector(".status");
const statusMark = (card: BirdnetGoServerCard) => status(card)?.querySelector("bn-status");
const meters = (card: BirdnetGoServerCard) => [...root(card).querySelectorAll<BnMeter>("bn-meter")];
const stream = (card: BirdnetGoServerCard, name: string) =>
  root(card).querySelector(`[data-stream='${name}']`);

async function patchServer(card: BirdnetGoServerCard, change: Partial<ServerStatus>) {
  const state = (card as unknown as { storeState: object }).storeState;
  const s = (card as unknown as { snapshot: Snapshot }).snapshot;
  (card as unknown as { storeState: unknown }).storeState = {
    ...state,
    snapshot: { ...s, server: { ...s.server, ...change } },
  };
  await card.updateComplete;
}

describe("humanDuration", () => {
  it("uses the two largest units", () => {
    const min = 60_000;
    expect(humanDuration(30_000, "en")).toBeNull();
    expect(humanDuration(min, "en")).toBe("1 minute");
    expect(humanDuration(192 * min, "en")).toBe("3 hours 12 minutes");
    expect(humanDuration(887_627_000, "en")).toBe("10 days 6 hours");
    expect(humanDuration((10 * 1440 + 5) * min, "en")).toBe("10 days");
  });
});

describe("birdnet-go-server-card: registration and config", () => {
  it("is in the card picker, has an editor and validates options", async () => {
    expect(customElements.get("birdnet-go-server-card")).toBe(BirdnetGoServerCard);
    expect(window.customCards?.some((c) => c.type === "birdnet-go-server-card")).toBe(true);
    const editor = await BirdnetGoServerCard.getConfigElement();
    expect(editor.tagName.toLowerCase()).toBe("birdnet-go-server-card-editor");
    const card = document.createElement("birdnet-go-server-card");
    const base = { type: "custom:birdnet-go-server-card" };
    expect(() => card.setConfig({ ...base, show_resources: "no" })).toThrow("show_resources");
    expect(() => card.setConfig({ ...base, show_details: 0 })).toThrow("show_details");
  });
});

describe("birdnet-go-server-card: online", () => {
  it("shows status, uptime, both streams, meters and details", async () => {
    const card = await mount();
    expect(card.viewState).toBe("ready");
    expect(text(card)).toContain("BirdNET-Go server");
    expect(statusMark(card)?.getAttribute("tone")).toBe("good");
    expect(statusMark(card)?.textContent?.trim()).toBe("Online");
    expect(text(card)).toContain("Up 10 days, since");
    for (const name of ["live", "audio"]) {
      expect(stream(card, name)?.getAttribute("data-connected")).toBe("true");
      expect(stream(card, name)?.textContent).toContain("Connected");
    }
    expect(meters(card).map((m) => m.value)).toEqual([12.4, 36.1, 80.2]);
    expect(meters(card).map((m) => [m.warn, m.bad])).toEqual([[75, 90], [75, 90], [75, 90]]);
    expect(text(card)).toContain("9.2 GB free of 48.9 GB");
    expect(text(card)).toContain("Version 20260716");
    expect(text(card)).toContain("Database connected");
    expect(text(card)).toContain("Access: password");
  });

  it("tones meters at the thresholds", async () => {
    const card = await mount();
    await patchServer(card, { cpu_percent: 74.9, memory_percent: 75, disk_used_percent: 90 });
    await Promise.all(meters(card).map((m) => m.updateComplete));
    expect(meters(card).map((m) => m.shadowRoot?.querySelector<HTMLElement>(".fill")?.dataset.tone)).toEqual([
      "accent",
      "warn",
      "bad",
    ]);
  });

  it("names a dropped detection stream but keeps the figures", async () => {
    const card = await mount();
    await patchServer(card, { stream_connected: false });
    expect(statusMark(card)?.getAttribute("tone")).toBe("warn");
    expect(text(card)).toContain("Online, live updates reconnecting");
    expect(text(card)).toContain("New detections may arrive late");
    expect(stream(card, "live")?.textContent).toContain("Reconnecting");
    expect(stream(card, "audio")?.textContent).toContain("Connected");
    expect(meters(card)).toHaveLength(3);
    expect(text(card)).not.toContain("Offline");
  });

  it("names a dropped sound-level stream, and omits it when levels are off", async () => {
    const card = await mount();
    await patchServer(card, { audio_stream_connected: false });
    expect(text(card)).toContain("Online, sound levels reconnecting");
    expect(stream(card, "audio")?.getAttribute("data-connected")).toBe("false");
    await patchServer(card, { audio_stream_connected: null });
    expect(stream(card, "audio")).toBeNull();
    expect(statusMark(card)?.textContent?.trim()).toBe("Online");
  });

  it("omits what is unknown", async () => {
    const card = await mount();
    await patchServer(card, { started_at: null, version: null, disk_free_gb: null, cpu_percent: null });
    expect(root(card).querySelector(".uptime")).toBeNull();
    expect(text(card)).not.toContain("Version");
    expect(text(card)).not.toContain("free of");
  });

  it("honours show_resources and show_details", async () => {
    const card = await mount("ready", { show_resources: false, show_details: false });
    expect(meters(card)).toHaveLength(0);
    expect(root(card).querySelector(".details")).toBeNull();
    expect(statusMark(card)).not.toBeNull();
  });
});

describe("birdnet-go-server-card: states", () => {
  it("loading: a skeleton", async () => {
    const card = await mount("loading");
    expect(root(card).querySelector("[aria-busy='true'] .sk-status")).not.toBeNull();
    expect(status(card)).toBeNull();
  });

  it("offline: says so with a cause, and removes stale figures without dimming", async () => {
    const card = await mount("offline");
    expect(status(card)?.getAttribute("data-status")).toBe("offline");
    expect(statusMark(card)?.getAttribute("tone")).toBe("bad");
    expect(text(card)).toContain("Offline");
    expect(text(card)).toContain("Last seen 12 minutes ago");
    expect(text(card)).toContain("Home Assistant cannot reach BirdNET-Go");
    expect(meters(card)).toHaveLength(0);
    expect(root(card).querySelector(".streams")).toBeNull();
    expect(root(card).querySelector(".uptime")).toBeNull();
    expect(root(card).querySelector(".bn-stale")).toBeNull();
    expect(text(card)).toContain("Version 20260716");
    await patchServer(card, { error: { code: "auth_failed", message: "x" } });
    expect(text(card)).toContain("BirdNET-Go rejected the password");
  });

  it("guest: says what is hidden", async () => {
    const card = await mount("guest");
    expect(text(card)).toContain("Access: guest (limited)");
    expect(text(card)).toContain("Sources and sound levels are hidden.");
    expect(stream(card, "audio")).toBeNull();
    expect(stream(card, "live")).not.toBeNull();
  });

  it("error: a message and no server content", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = await mount("error");
    expect(card.viewState).toBe("error");
    expect(status(card)).toBeNull();
  });
});
