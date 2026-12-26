import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { BirdnetGoSourcesCard } from "./sources-card";
import type { BirdnetGoSourcesCardEditor } from "./sources-editor";
import { formatDuration, sourceStatus } from "./status";
import { defineHaStubs } from "../../demo/ha-stubs";
import { createMockHass, type DemoScenario } from "../../demo/mock-hass";
import type { StoreState } from "../../data/store";
import type { Snapshot, SourceState } from "../../types/contract";
import type { HaFormSchema, HomeAssistant } from "../../types/ha";
import type { BnLevelMeter } from "../../components/bn-level-meter";
import * as dialog from "../species/dialog";

defineHaStubs();

type Card = BirdnetGoSourcesCard;

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

const wait = () => new Promise((r) => setTimeout(r, 20));

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
  setup: (hass: HomeAssistant) => void = () => undefined,
): Promise<Card> {
  const card = document.createElement("birdnet-go-sources-card");
  card.setConfig({ type: "custom:birdnet-go-sources-card", ...config });
  const hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
  setup(hass);
  card.hass = hass;
  document.body.append(card);
  mounted.push(card);
  await wait();
  await card.updateComplete;
  return card;
}

const root = (card: Card) => card.shadowRoot as ShadowRoot;
const storeState = (card: Card) => (card as unknown as { storeState: StoreState }).storeState;
const tiles = (card: Card) => [...root(card).querySelectorAll<HTMLElement>(".tile")];
const rows = (card: Card) => [...root(card).querySelectorAll<HTMLElement>(".row")];
const names = (items: HTMLElement[]) =>
  items.map((el) => el.querySelector(".name")?.textContent?.trim());
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, " ").trim();
const meter = (el: Element | undefined) =>
  el?.querySelector("bn-level-meter") as BnLevelMeter | undefined;

/** Replace parts of the store state, as a later event would. */
async function patch(
  card: Card,
  changes: Partial<StoreState> & { server?: Partial<Snapshot["server"]> },
  source?: (s: SourceState) => SourceState,
): Promise<void> {
  const state = storeState(card);
  const snapshot = state.snapshot as Snapshot;
  const { server, ...rest } = changes;
  (card as unknown as { storeState: StoreState }).storeState = {
    ...state,
    ...rest,
    snapshot: {
      ...snapshot,
      server: { ...snapshot.server, ...server },
      sources: source ? snapshot.sources.map(source) : snapshot.sources,
    },
  };
  await card.updateComplete;
}

describe("birdnet-go-sources-card: registration and config", () => {
  it("replaces the placeholder and is in the card picker", () => {
    expect(customElements.get("birdnet-go-sources-card")).toBe(BirdnetGoSourcesCard);
    const entry = window.customCards?.find((c) => c.type === "birdnet-go-sources-card");
    expect(entry?.name).toBe("BirdNET-Go sources");
    expect(BirdnetGoSourcesCard.getStubConfig()).toEqual({
      type: "custom:birdnet-go-sources-card",
    });
  });

  it("validates options with readable errors", () => {
    const card = document.createElement("birdnet-go-sources-card");
    const base = { type: "custom:birdnet-go-sources-card" };
    expect(() => card.setConfig({ ...base, sources: "deck" })).toThrow("sources must be a list");
    expect(() => card.setConfig({ ...base, sources: [1] })).toThrow("sources must be a list");
    expect(() => card.setConfig({ ...base, compact: "yes" })).toThrow("compact must be true or false");
    expect(() => card.setConfig({ ...base, show_levels: 1 })).toThrow("show_levels");
    expect(() => card.setConfig({ ...base, show_pending: null })).toThrow("show_pending");
    expect(() => card.setConfig({ ...base, sources: [], unknown: 1 })).not.toThrow();
  });

  it("subscribes to levels and pending only when shown", async () => {
    const subscribe = async (config: Record<string, unknown>) => {
      const card = await mount("ready", config);
      const log = (card.hass as ReturnType<typeof createMockHass>).mockLog;
      return log.messages.find((m) => m.type === "birdnet_go/subscribe");
    };
    expect(await subscribe({})).toMatchObject({ levels: true, pending: true });
    const off = await subscribe({ show_levels: false, show_pending: false });
    expect(off?.levels).toBeFalsy();
    expect(off?.pending).toBeFalsy();
  });
});

describe("birdnet-go-sources-card: tiles", () => {
  it("shows each source with its last species, confidence, status, level and count", async () => {
    const card = await mount();
    expect(text(root(card).querySelector(".bn-title"))).toBe("Sources");
    expect(names(tiles(card))).toEqual(["Deck", "Front Yard", "Guest Gate"]);
    const source = storeState(card).snapshot?.sources[0] as SourceState;
    const tile = tiles(card)[0] as HTMLElement;
    expect(tile.querySelector("bn-species-name")?.species).toEqual(source.last_detection?.species);
    expect(tile.querySelector("bn-species-image")?.path).toBe(source.last_detection?.species.image);
    expect(tile.querySelector("bn-confidence")?.value).toBe(source.last_detection?.confidence);
    expect(tile.querySelector("bn-status")?.getAttribute("tone")).toBe("good");
    expect(text(tile.querySelector("bn-status"))).toMatch(/^Heard .*ago$/);
    expect(meter(tile)?.level).toBe(34);
    expect(meter(tile)?.compact).toBe(false);
    expect(text(tile.querySelector(".today"))).toBe("61 detections today");
  });

  it("follows the configured sources and their order, ignoring unknown keys", async () => {
    const card = await mount("ready", { sources: ["guest_gate", "nowhere", "deck"] });
    expect(names(tiles(card))).toEqual(["Guest Gate", "Deck"]);
    expect(root(card).querySelector(".tiles")?.getAttribute("data-count")).toBe("2");
    const none = await mount("ready", { sources: ["nowhere"] });
    expect(none.viewState).toBe("empty");
    expect(root(none).querySelector("bn-state")?.heading).toBe(
      "None of the chosen sources are reported",
    );
  });

  it("counts 1 to 6 tiles for the grid", async () => {
    for (let count = 1; count <= 6; count++) {
      const card = await mount();
      const state = storeState(card);
      const snapshot = state.snapshot as Snapshot;
      const sources = Array.from({ length: count }, (_, i) => ({
        ...(snapshot.sources[0] as SourceState),
        key: `s${i}`,
      }));
      (card as unknown as { storeState: StoreState }).storeState = {
        ...state,
        snapshot: { ...snapshot, sources },
      };
      await card.updateComplete;
      expect(tiles(card)).toHaveLength(count);
      expect(root(card).querySelector(".tiles")?.getAttribute("data-count")).toBe(String(count));
    }
  });

  it("prefers live levels, and says when the input clips", async () => {
    const card = await mount();
    await patch(card, { levels: { deck: { level: 88, clipping: true } } });
    const m = meter(tiles(card)[0]);
    expect(m?.level).toBe(88);
    expect(m?.clipping).toBe(true);
    await m?.updateComplete;
    await m?.shadowRoot?.querySelector("bn-meter")?.updateComplete;
    expect(m?.shadowRoot?.querySelector("bn-meter")?.shadowRoot?.textContent).toContain("Clipping");
  });

  it("shows unavailable meters when the audio stream is down, none when unsupported", async () => {
    const card = await mount();
    await patch(card, { server: { audio_stream_connected: false } });
    expect(meter(tiles(card)[0])?.unavailable).toBe(true);
    await patch(card, { server: { audio_stream_connected: null } });
    expect(root(card).querySelector("bn-level-meter")).toBeNull();
    const off = await mount("ready", { show_levels: false });
    expect(root(off).querySelector("bn-level-meter")).toBeNull();
  });

  it("lists what a source is hearing, without rejected detections", async () => {
    const card = await mount();
    const species = storeState(card).snapshot?.recent[0]?.species as Snapshot["recent"][0]["species"];
    const pending = (name: string, status: string, key = "deck") => ({
      species: { ...species, common_name: name },
      source: { key, name: key },
      status,
      first_detected: new Date().toISOString(),
      last_updated: new Date().toISOString(),
      hit_count: 1,
    });
    await patch(card, {
      pending: [
        pending("House Finch", "active"),
        pending("House Finch", "approved"),
        pending("Canyon Wren", "active"),
        pending("Rock Dove", "rejected"),
      ],
    });
    expect(text(tiles(card)[0]?.querySelector(".hearing"))).toBe(
      "Hearing now: House Finch, Canyon Wren",
    );
    expect(tiles(card)[1]?.querySelector(".hearing")).toBeNull();
  });

  it("handles a source that is not reported, never heard, or without a count", async () => {
    const card = await mount();
    await patch(card, {}, (s) =>
      s.key === "deck"
        ? { ...s, present: false, level: null }
        : { ...s, last_detection: null, active: false, detections_today: null },
    );
    const [deck, yard] = tiles(card) as [HTMLElement, HTMLElement];
    expect(deck.querySelector("bn-status")?.getAttribute("tone")).toBe("warn");
    expect(text(deck.querySelector("bn-status"))).toContain("Not reported by BirdNET-Go");
    expect(text(deck.querySelector("[slot='detail']"))).toMatch(/^Heard /);
    expect(text(yard.querySelector("bn-status"))).toBe("No detections yet");
    expect(yard.querySelector(".species")).toBeNull();
    expect(yard.querySelector(".today")).toBeNull();
  });

  it("opens the species dialog from the species and more-info from the source", async () => {
    const show = vi.spyOn(dialog, "showSpeciesDialog");
    const card = await mount("ready", {}, (hass) => {
      hass.entities = {
        "sensor.deck_last_species": {
          entity_id: "sensor.deck_last_species",
          device_id: "demo-device-deck",
          platform: "birdnet_go",
          translation_key: "last_species",
        },
      };
    });
    const [deck, yard] = tiles(card) as [HTMLElement, HTMLElement];
    const moreInfo: unknown[] = [];
    card.addEventListener("hass-more-info", (ev) => moreInfo.push((ev as CustomEvent).detail));

    const species = deck.querySelector<HTMLButtonElement>(".species");
    expect(species?.getAttribute("aria-label")).toMatch(/^About .+, \d+% confidence$/);
    species?.click();
    const source = storeState(card).snapshot?.sources[0] as SourceState;
    expect(show).toHaveBeenCalledWith(card, {
      entryId: storeState(card).snapshot?.entry.entry_id,
      scientificName: source.last_detection?.species.scientific_name,
    });
    expect(moreInfo).toEqual([]);

    deck.querySelector<HTMLButtonElement>(".open")?.click();
    expect(moreInfo).toEqual([{ entityId: "sensor.deck_last_species" }]);
    // No entity, nothing to press.
    expect(yard.querySelector(".open")).toBeNull();
  });
});

describe("birdnet-go-sources-card: compact", () => {
  it("shows one row per source with a mini meter and no scientific name", async () => {
    const card = await mount("ready", { compact: true });
    expect(tiles(card)).toHaveLength(0);
    expect(names(rows(card))).toEqual(["Deck", "Front Yard", "Guest Gate"]);
    const row = rows(card)[0] as HTMLElement;
    expect(row.querySelector("bn-species-name")?.hasAttribute("hide-scientific")).toBe(true);
    expect(row.querySelector("bn-confidence")).toBeNull();
    expect(row.querySelector("bn-relative-time")).not.toBeNull();
    expect(meter(row)?.compact).toBe(true);
  });

  it("puts words beside clipping and unavailable meters", async () => {
    const card = await mount("ready", { compact: true });
    await patch(card, { levels: { deck: { level: 99, clipping: true } } });
    expect(text(rows(card)[0]?.querySelector(".meter-note"))).toBe("Clipping");
    await patch(card, { server: { audio_stream_connected: false } });
    expect(text(rows(card)[0]?.querySelector(".meter-note"))).toBe("Level unavailable");
  });

  it("says when a source is not reported", async () => {
    const card = await mount("ready", { compact: true });
    await patch(card, {}, (s) => ({ ...s, present: false }));
    expect(text(rows(card)[0]?.querySelector(".when"))).toContain("Not reported by BirdNET-Go");
  });
});

describe("birdnet-go-sources-card: states", () => {
  it("guest: the explanation and an action for admins, no tiles", async () => {
    const card = await mount("guest");
    expect(card.viewState).toBe("ready");
    expect(tiles(card)).toHaveLength(0);
    const state = root(card).querySelector("bn-state");
    expect(state?.getAttribute("kind")).toBe("notice");
    expect(state?.heading).toBe("Sources are hidden with guest access.");
    expect(state?.message).toBe("Add the BirdNET-Go password to see each microphone.");
    expect(text(state?.querySelector("a"))).toBe("Open integration");

    const user = await mount("guest", { compact: true }, (hass) => {
      hass.user = { id: "u", name: "u", is_admin: false, is_owner: false };
    });
    expect(root(user).querySelector("bn-state a")).toBeNull();
  });

  it("empty, loading, offline and error", async () => {
    const empty = await mount("ready");
    const state = storeState(empty);
    (empty as unknown as { storeState: StoreState }).storeState = {
      ...state,
      snapshot: { ...(state.snapshot as Snapshot), sources: [] },
    };
    await empty.updateComplete;
    expect(empty.viewState).toBe("empty");
    expect(root(empty).querySelector("bn-state")?.heading).toBe("No audio sources found");

    const loading = await mount("loading");
    expect(root(loading).querySelectorAll("[aria-busy='true'] .tile")).toHaveLength(2);

    const offline = await mount("offline");
    expect(offline.viewState).toBe("offline");
    expect(root(offline).querySelector(".bn-stale")?.hasAttribute("inert")).toBe(true);
    expect(meter(tiles(offline)[0])?.unavailable).toBe(true);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = await mount("error");
    expect(error.viewState).toBe("error");
    expect(tiles(error)).toHaveLength(0);
  });
});

describe("sourceStatus", () => {
  const hass = createMockHass({ liveIntervalMs: 0 });
  const now = Date.parse("2026-12-26T12:00:00Z");
  const source = (minutes: number, active: boolean) =>
    ({
      present: true,
      active,
      last_detection: { detected_at: new Date(now - minutes * 60_000).toISOString() },
    }) as SourceState;

  it("says heard while active and how long it has been quiet otherwise", () => {
    expect(sourceStatus(source(2, true), hass, now)).toEqual({
      tone: "good",
      text: "Heard 2 minutes ago",
    });
    expect(sourceStatus(source(185, false), hass, now)).toEqual({
      tone: "neutral",
      text: "Quiet for 3 hours",
    });
    expect(formatDuration(45 * 60_000, hass)).toBe("45 minutes");
    expect(formatDuration(26 * 3_600_000, hass)).toBe("1 day");
  });
});

describe("birdnet-go-sources-card-editor", () => {
  class FakeHaForm extends HTMLElement {
    schema: HaFormSchema[] = [];
    data: Record<string, unknown> = {};
    computeLabel?: (field: { name: string }) => string;
  }
  if (!customElements.get("ha-form")) customElements.define("ha-form", FakeHaForm);

  async function editor(scenario: DemoScenario, config: Record<string, unknown> = {}) {
    const el = (await BirdnetGoSourcesCard.getConfigElement()) as BirdnetGoSourcesCardEditor;
    el.setConfig({ type: "custom:birdnet-go-sources-card", ...config });
    el.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
    document.body.append(el);
    mounted.push(el);
    await new Promise((r) => setTimeout(r, 30));
    await el.updateComplete;
    return { el, form: el.shadowRoot?.querySelector("ha-form") as FakeHaForm };
  }

  const flat = (schema: readonly HaFormSchema[]): HaFormSchema[] =>
    schema.flatMap((f) => ("schema" in f ? flat(f.schema) : [f]));
  type Select = { disabled?: boolean; selector: { select: { options: { value: string }[] } } };
  const select = (form: FakeHaForm) =>
    flat(form.schema).find((f) => f.name === "sources") as unknown as Select;

  it("offers every option, with labels, and keeps unlisted sources", async () => {
    const { form } = await editor("ready", { sources: ["old_mic"] });
    const fields = flat(form.schema);
    expect(fields.map((f) => f.name)).toEqual([
      "title",
      "sources",
      "compact",
      "show_levels",
      "show_pending",
    ]);
    for (const field of fields) expect(form.computeLabel?.(field)).not.toBe(field.name);
    expect(select(form).selector.select.options.map((o) => o.value)).toEqual([
      "deck",
      "front_yard",
      "guest_gate",
      "old_mic",
    ]);
  });

  it("saves only what differs from the defaults", async () => {
    const { el, form } = await editor("ready");
    const seen: unknown[] = [];
    el.addEventListener("config-changed", (ev) => seen.push((ev as CustomEvent).detail.config));
    form.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { sources: [], compact: true, show_levels: true, show_pending: false } },
      }),
    );
    expect(seen).toEqual([
      { type: "custom:birdnet-go-sources-card", compact: true, show_pending: false },
    ]);
  });

  it("explains guest mode", async () => {
    const { el, form } = await editor("guest");
    expect(select(form).disabled).toBe(true);
    expect(el.shadowRoot?.querySelector(".hint")?.textContent).toContain("guest access");
  });
});
