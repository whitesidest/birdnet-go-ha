import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { BirdnetGoDetectionCard, PIN_TIMEOUT_MS } from "./detection-card";
import type { BirdnetGoDetectionCardEditor } from "./detection-editor";
import { defineHaStubs } from "../../demo/ha-stubs";
import { createMockHass, type DemoScenario, type MockHassOptions } from "../../demo/mock-hass";
import type { Detection, Snapshot } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import type { BnConfidence } from "../../components/bn-confidence";
import type { BnRelativeTime } from "../../components/bn-relative-time";
import type { BnSpeciesImage } from "../../components/bn-species-image";

defineHaStubs();

type Card = BirdnetGoDetectionCard;

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.useRealTimers();
});

const settle = async (card: Card, ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await card.updateComplete;
};

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
  options: MockHassOptions = {},
): Promise<Card> {
  const card = document.createElement("birdnet-go-detection-card");
  card.setConfig({ type: "custom:birdnet-go-detection-card", ...config });
  card.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0, ...options });
  document.body.append(card);
  mounted.push(card);
  await settle(card);
  return card;
}

const root = (card: Card) => card.shadowRoot as ShadowRoot;
const snapshotOf = (card: Card) => (card as unknown as { snapshot: Snapshot }).snapshot;
const heroName = (card: Card) =>
  root(card).querySelector("bn-species-name")?.species?.common_name;
const rows = (card: Card) => [...root(card).querySelectorAll<HTMLButtonElement>(".recent .row")];
const rowNames = (card: Card) => rows(card).map((r) => r.querySelector(".name")?.textContent?.trim());
const player = (card: Card) => root(card).querySelector("bn-spectrogram-player");

/** Push a newer detection through the store, as the live stream would. */
async function arrive(card: Card, overrides: Partial<Detection> = {}): Promise<Detection> {
  const s = snapshotOf(card);
  const base = s.recent[1] as Detection;
  const detection: Detection = { ...base, id: 99_000 + Math.floor(Math.random() * 1000), ...overrides };
  const store = (card as unknown as { entryStore: { state: unknown } }).entryStore as unknown as {
    state: { snapshot: Snapshot };
  };
  const next = { ...s, latest: detection, recent: [detection, ...s.recent].slice(0, 20) };
  // The store treats state as immutable; replace it the way an update event does.
  (card as unknown as { storeState: unknown }).storeState = { ...store.state, snapshot: next };
  await card.updateComplete;
  return detection;
}

describe("birdnet-go-detection-card: registration and config", () => {
  it("replaces the placeholder and is in the card picker", () => {
    expect(customElements.get("birdnet-go-detection-card")).toBe(BirdnetGoDetectionCard);
    const entry = window.customCards?.find((c) => c.type === "birdnet-go-detection-card");
    expect(entry?.name).toBe("BirdNET-Go detection");
    expect(entry?.preview).toBe(true);
    expect(BirdnetGoDetectionCard.getStubConfig()).toEqual({ type: "custom:birdnet-go-detection-card" });
  });

  it("validates options with readable errors and ignores unknown keys", () => {
    const card = document.createElement("birdnet-go-detection-card");
    const base = { type: "custom:birdnet-go-detection-card" };
    expect(() => card.setConfig({ ...base, recent_count: 13 })).toThrow("recent_count must be a whole number from 0 to 12");
    expect(() => card.setConfig({ ...base, recent_count: 2.5 })).toThrow("recent_count");
    expect(() => card.setConfig({ ...base, show_audio: "yes" })).toThrow("show_audio must be true or false");
    expect(() => card.setConfig({ ...base, show_spectrogram: 1 })).toThrow("show_spectrogram");
    expect(() => card.setConfig({ ...base, source: 7 })).toThrow("source must be a source key");
    expect(() => card.setConfig({ ...base, source: "", from_the_future: true })).not.toThrow();
    expect(card.getGridOptions()).toEqual({ columns: 12, min_columns: 6, rows: "auto" });
    expect(card.getCardSize()).toBeGreaterThan(3);
  });
});

describe("birdnet-go-detection-card: ready", () => {
  it("shows the latest detection: photo, names, confidence, source, time and credit", async () => {
    const card = await mount();
    expect(card.viewState).toBe("ready");
    const latest = snapshotOf(card).latest as Detection;
    // No card title: the species name is the heading.
    expect(root(card).querySelector(".bn-title")).toBeNull();
    const name = root(card).querySelector("bn-species-name");
    expect(name?.species).toBe(latest.species);
    expect(name?.getAttribute("size")).toBe("hero");
    expect(name?.shadowRoot?.querySelector("[role='heading']")?.textContent?.trim()).toBe("American Crow");
    expect(name?.shadowRoot?.querySelector(".scientific")?.textContent?.trim()).toBe("Corvus brachyrhynchos");
    expect(root(card).querySelector<BnSpeciesImage>(".hero bn-species-image")?.path).toBe(latest.species.image);
    expect(root(card).querySelector<BnConfidence>(".meta bn-confidence")?.value).toBe(latest.confidence);
    expect(root(card).querySelector(".meta .source")?.textContent?.trim()).toBe(latest.source?.name);
    expect(root(card).querySelector<BnRelativeTime>(".meta bn-relative-time")?.datetime).toBe(latest.detected_at);
    // The credit is rendered for both layouts; CSS shows one of them.
    const credits = [...root(card).querySelectorAll("bn-photo-credit")];
    expect(credits).toHaveLength(2);
    for (const credit of credits) expect(credit.credit).toBe(latest.species.image_credit);
    expect(credits[0]?.shadowRoot?.textContent).toContain("Demo Photographer");
  });

  it("plays the clip and shows the spectrogram through the signed proxy", async () => {
    const card = await mount();
    const latest = snapshotOf(card).latest as Detection;
    const p = player(card);
    expect(p?.spectrogram).toBe(latest.media.spectrogram);
    expect(p?.audio).toBe(latest.media.audio);
    expect(p?.label).toBe("Recording of American Crow");
    await settle(card, 80);
    const hass = card.hass as ReturnType<typeof createMockHass>;
    const signed = hass.mockLog.messages
      .filter((m) => m.type === "birdnet_go/media/sign")
      .flatMap((m) => m.paths as string[]);
    expect(signed).toContain(latest.media.spectrogram);
    expect(signed).toContain(latest.media.audio);
    expect(signed).toContain(latest.species.image);
    // Nothing in the card's own tree or the player's loads an unsigned path.
    const sources = [
      ...root(card).querySelectorAll("img, audio"),
      ...(p?.shadowRoot?.querySelectorAll("img, audio") ?? []),
    ].map((n) => n.getAttribute("src") ?? "");
    for (const src of sources) expect(src).not.toContain("/api/birdnet_go/");
  });

  it("honours show_spectrogram and show_audio", async () => {
    const noAudio = await mount("ready", { show_audio: false });
    expect(player(noAudio)?.audio).toBeNull();
    expect(player(noAudio)?.spectrogram).not.toBeNull();
    const noImage = await mount("ready", { show_spectrogram: false });
    expect(player(noImage)?.spectrogram).toBeNull();
    expect(player(noImage)?.audio).not.toBeNull();
    const neither = await mount("ready", { show_spectrogram: false, show_audio: false });
    expect(player(neither)).toBeNull();
  });

  it("lists earlier detections without the shown one, up to recent_count", async () => {
    const card = await mount();
    const s = snapshotOf(card);
    expect(rowNames(card)).toEqual(s.recent.slice(1, 5).map((d) => d.species.common_name));
    const first = rows(card)[0];
    expect(first?.querySelector(".src")?.textContent).toBe(s.recent[1]?.source?.name);
    expect(first?.querySelector("bn-relative-time")?.getAttribute("format")).toBe("time");
    expect(first?.querySelector("bn-confidence")?.getAttribute("variant")).toBe("figure");
    expect(root(card).querySelector(".recent")?.getAttribute("aria-label")).toBe("Earlier detections");

    const twelve = await mount("ready", { recent_count: 12 });
    expect(rows(twelve)).toHaveLength(11);
    const none = await mount("ready", { recent_count: 0 });
    expect(root(none).querySelector(".recent")).toBeNull();
  });

  it("omits the band for a detection without a clip", async () => {
    const card = await mount();
    const noClip = snapshotOf(card).recent.find((d) => d.media.audio === null) as Detection;
    await arrive(card, { ...noClip, id: 99_999 });
    expect(heroName(card)).toBe(noClip.species.common_name);
    expect(player(card)).toBeNull();
  });

  it("shows the New badge only for a first-ever species", async () => {
    const card = await mount();
    expect(root(card).querySelector("bn-badge")).toBeNull();
    const fresh = snapshotOf(card).recent.find((d) => d.is_new_species) as Detection;
    await arrive(card, { ...fresh, id: 99_998 });
    const badge = root(card).querySelector("bn-badge");
    expect(badge?.getAttribute("kind")).toBe("new");
    await badge?.updateComplete;
    expect(badge?.shadowRoot?.textContent?.trim()).toBe("New");
  });

  it("opens the species dialog from the photo", async () => {
    const card = await mount();
    const button = root(card).querySelector<HTMLButtonElement>(".photo");
    expect(button?.getAttribute("aria-label")).toBe("About American Crow");
    expect(() => button?.click()).not.toThrow();
  });
});

describe("birdnet-go-detection-card: source filter", () => {
  it("shows only that source's detections", async () => {
    const card = await mount("ready", { source: "deck" });
    const s = snapshotOf(card);
    const deck = s.recent.filter((d) => d.source?.key === "deck");
    expect(root(card).querySelector(".meta .source")?.textContent?.trim()).toBe("Deck");
    expect(heroName(card)).toBe(deck[0]?.species.common_name);
    expect(rowNames(card)).toEqual(deck.slice(1, 5).map((d) => d.species.common_name));
  });

  it("falls back to the source's last detection, then to the empty state", async () => {
    const card = await mount("ready", { source: "deck" });
    const s = snapshotOf(card);
    const last = s.sources.find((x) => x.key === "deck")?.last_detection as Detection;
    (card as unknown as { storeState: unknown }).storeState = {
      ...(card as unknown as { storeState: object }).storeState,
      snapshot: { ...s, recent: s.recent.filter((d) => d.source?.key !== "deck") },
    };
    await card.updateComplete;
    expect(heroName(card)).toBe(last.species.common_name);
    expect(rows(card)).toHaveLength(0);

    const unknown = await mount("ready", { source: "nowhere" });
    expect(unknown.viewState).toBe("empty");
  });
});

describe("birdnet-go-detection-card: pinning", () => {
  it("pins a pressed row as the hero until Back to latest", async () => {
    const card = await mount();
    const s = snapshotOf(card);
    rows(card)[1]?.click();
    await card.updateComplete;
    expect(heroName(card)).toBe(s.recent[2]?.species.common_name);
    // The latest moves into the list; the pinned one leaves it.
    expect(rowNames(card)[0]).toBe(s.recent[0]?.species.common_name);
    expect(rowNames(card)).not.toContain(s.recent[2]?.species.common_name);
    const back = root(card).querySelector<HTMLButtonElement>(".back");
    expect(back?.textContent?.trim()).toBe("Back to latest");

    // New detections update the list but not the hero.
    const arrived = await arrive(card);
    expect(heroName(card)).toBe(s.recent[2]?.species.common_name);
    expect(rows(card)[0]?.querySelector("bn-relative-time")?.datetime).toBe(arrived.detected_at);

    back?.click();
    await card.updateComplete;
    expect(root(card).querySelector(".back")).toBeNull();
    expect(root(card).querySelector<BnRelativeTime>(".meta bn-relative-time")?.datetime).toBe(arrived.detected_at);
  });

  it("lets go of the pin after two minutes without interaction", async () => {
    const card = await mount();
    const latestName = heroName(card);
    vi.useFakeTimers();
    rows(card)[0]?.click();
    await card.updateComplete;
    expect(heroName(card)).not.toBe(latestName);
    vi.advanceTimersByTime(PIN_TIMEOUT_MS - 1000);
    // Interaction restarts the two minutes.
    root(card).querySelector(".detection")?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    vi.advanceTimersByTime(PIN_TIMEOUT_MS - 1000);
    await card.updateComplete;
    expect(root(card).querySelector(".back")).not.toBeNull();
    vi.advanceTimersByTime(2000);
    await card.updateComplete;
    expect(root(card).querySelector(".back")).toBeNull();
    expect(heroName(card)).toBe(latestName);
  });

  it("keeps the hero while its clip is being listened to, then moves on", async () => {
    const card = await mount();
    const before = heroName(card);
    const p = player(card) as HTMLElement;
    p.dispatchEvent(new CustomEvent("bn-playback", { detail: { state: "playing" }, bubbles: true, composed: true }));
    const arrived = await arrive(card);
    expect(heroName(card)).toBe(before);
    expect(rows(card)[0]?.querySelector("bn-relative-time")?.datetime).toBe(arrived.detected_at);
    p.dispatchEvent(new CustomEvent("bn-playback", { detail: { state: "ended" }, bubbles: true, composed: true }));
    await card.updateComplete;
    expect(heroName(card)).toBe(arrived.species.common_name);
  });

  it("swaps the hero at once when nothing is playing", async () => {
    const card = await mount();
    const arrived = await arrive(card);
    expect(heroName(card)).toBe(arrived.species.common_name);
    expect(root(card).querySelector<BnRelativeTime>(".meta bn-relative-time")?.datetime).toBe(arrived.detected_at);
  });
});

describe("birdnet-go-detection-card: states", () => {
  it("loading: a skeleton shaped like the card, no spinner", async () => {
    const card = await mount("loading", { recent_count: 3 });
    expect(card.viewState).toBe("loading");
    const busy = root(card).querySelector("[aria-busy='true']");
    expect(busy?.querySelector(".hero .sk-photo")).not.toBeNull();
    expect(busy?.querySelector(".sk-band")).not.toBeNull();
    expect(busy?.querySelectorAll(".sk-row")).toHaveLength(3);
    expect(root(card).querySelector("bn-species-name")).toBeNull();
    const bare = await mount("loading", { show_spectrogram: false, show_audio: false, recent_count: 0 });
    expect(root(bare).querySelector(".sk-band")).toBeNull();
  });

  it("empty: says what is missing and what will fill it", async () => {
    const card = await mount("empty");
    expect(card.viewState).toBe("empty");
    const state = root(card).querySelector("bn-state");
    expect(state?.getAttribute("kind")).toBe("empty");
    expect(state?.heading).toBe("No detections yet");
    expect(state?.message).toBe("BirdNET-Go is listening. The first bird it hears appears here.");
    expect(root(card).querySelector(".hero")).toBeNull();
  });

  it("offline: the last detection, dimmed and inert, with playback disabled", async () => {
    const card = await mount("offline");
    expect(card.viewState).toBe("offline");
    const text = root(card).textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain("BirdNET-Go is offline");
    expect(text).toContain("Last update 12 minutes ago");
    const stale = root(card).querySelector(".bn-stale");
    expect(stale?.hasAttribute("inert")).toBe(true);
    expect(stale?.querySelector("bn-species-name")).not.toBeNull();
    expect(player(card)?.disabled).toBe(true);
  });

  it("error: the cause and one action, no stale content", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const card = await mount("error");
    expect(card.viewState).toBe("error");
    const text = root(card).textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain("Something went wrong loading BirdNET-Go data.");
    expect(text).toContain("Try again");
    expect(root(card).querySelector(".hero")).toBeNull();
  });

  it("guest: content without source labels, and the source option is ignored", async () => {
    const card = await mount("guest", { source: "deck" });
    expect(card.viewState).toBe("ready");
    expect(root(card).querySelector(".meta .source")).toBeNull();
    expect(root(card).querySelector(".recent")?.getAttribute("data-sources")).toBe("none");
    expect(root(card).querySelector(".src")).toBeNull();
    expect(rows(card)).toHaveLength(4);
    expect(heroName(card)).toBe(snapshotOf(card).latest?.species.common_name);
  });
});

describe("birdnet-go-detection-card-editor", () => {
  class FakeHaForm extends HTMLElement {
    schema: HaFormSchema[] = [];
    data: Record<string, unknown> = {};
    computeLabel?: (field: { name: string }) => string;
    computeHelper?: (field: { name: string }) => string | undefined;
  }
  if (!customElements.get("ha-form")) customElements.define("ha-form", FakeHaForm);

  async function editor(scenario: DemoScenario, config: Record<string, unknown> = {}) {
    const el = (await BirdnetGoDetectionCard.getConfigElement()) as BirdnetGoDetectionCardEditor;
    expect(el.tagName.toLowerCase()).toBe("birdnet-go-detection-card-editor");
    el.setConfig({ type: "custom:birdnet-go-detection-card", ...config });
    el.hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0 });
    document.body.append(el);
    mounted.push(el);
    await new Promise((r) => setTimeout(r, 30));
    await el.updateComplete;
    return { el, form: el.shadowRoot?.querySelector("ha-form") as FakeHaForm };
  }

  const flat = (schema: readonly HaFormSchema[]): HaFormSchema[] =>
    schema.flatMap((f) => ("schema" in f ? flat(f.schema) : [f]));

  it("offers every option of the card, with defaults and labels", async () => {
    const { form } = await editor("ready");
    const fields = flat(form.schema);
    expect(fields.map((f) => f.name)).toEqual(["title", "source", "show_spectrogram", "show_audio", "recent_count"]);
    expect(form.data).toMatchObject({ show_spectrogram: true, show_audio: true, recent_count: 4 });
    const source = fields.find((f) => f.name === "source") as unknown as { selector: { select: { options: { value: string; label: string }[] } } };
    expect(source.selector.select.options).toEqual([
      { value: "deck", label: "Deck" },
      { value: "front_yard", label: "Front Yard" },
      { value: "guest_gate", label: "Guest Gate" },
    ]);
    const count = fields.find((f) => f.name === "recent_count") as unknown as { selector: { number: { min: number; max: number } } };
    expect(count.selector.number).toMatchObject({ min: 0, max: 12 });
    for (const field of fields) expect(form.computeLabel?.(field)).not.toBe(field.name);
    expect(form.computeLabel?.({ name: "show_audio" })).toBe("Show the playback control");
    expect(form.computeHelper?.({ name: "source" })).toContain("Leave empty for all sources");
  });

  it("keeps a configured source that the server no longer lists", async () => {
    const { form } = await editor("ready", { source: "old_mic" });
    const source = flat(form.schema).find((f) => f.name === "source") as unknown as { selector: { select: { options: { value: string }[] } } };
    expect(source.selector.select.options.map((o) => o.value)).toContain("old_mic");
  });

  it("fires config-changed without default values", async () => {
    const { el, form } = await editor("ready");
    const seen: unknown[] = [];
    el.addEventListener("config-changed", (ev) => seen.push((ev as CustomEvent<{ config: unknown }>).detail.config));
    form.dispatchEvent(
      new CustomEvent("value-changed", {
        detail: { value: { title: "", source: "deck", show_spectrogram: true, show_audio: false, recent_count: 4 } },
      }),
    );
    expect(seen).toEqual([{ type: "custom:birdnet-go-detection-card", source: "deck", show_audio: false }]);
  });

  it("explains that the source option is ignored in guest mode", async () => {
    const { el, form } = await editor("guest");
    const source = flat(form.schema).find((f) => f.name === "source") as { disabled?: boolean };
    expect(source.disabled).toBe(true);
    expect(el.shadowRoot?.querySelector(".hint")?.textContent).toContain("Sources are hidden with guest access");
  });
});
