import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { BirdnetGoSpeciesCard, REFETCH_MIN_MS } from "./species-card";
import type { BirdnetGoSpeciesCardEditor } from "./species-editor";
import { sortSpecies } from "./sort";
import { clearCommandCache } from "../../data/commands";
import { defineHaStubs } from "../../demo/ha-stubs";
import { buildSpecies, WEEK_ONLY_SEEDS, SPECIES_SEEDS } from "../../demo/fixtures";
import { createMockHass, type DemoScenario, type MockHassOptions } from "../../demo/mock-hass";
import type { Snapshot, SpeciesStats } from "../../types/contract";
import type { HassMessage, HaFormSchema } from "../../types/ha";
import type { BnDayRibbon } from "../../components/bn-day-ribbon";
import type { BnSegmented } from "../../components/bn-segmented";

defineHaStubs();

type Card = BirdnetGoSpeciesCard;
type MockHass = ReturnType<typeof createMockHass>;

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  document.querySelectorAll("birdnet-go-species-dialog").forEach((el) => el.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settle = async (card: Card, ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await card.updateComplete;
};

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
  options: MockHassOptions = {},
  patch?: (hass: MockHass) => void,
): Promise<Card> {
  const card = document.createElement("birdnet-go-species-card");
  card.setConfig({ type: "custom:birdnet-go-species-card", ...config });
  const hass = createMockHass({ scenario, snapshotDelayMs: 0, liveIntervalMs: 0, ...options });
  hass.locale = { ...hass.locale, language: "en", time_format: "12" };
  patch?.(hass);
  card.hass = hass;
  document.body.append(card);
  mounted.push(card);
  await settle(card);
  return card;
}

const root = (card: Card) => card.shadowRoot as ShadowRoot;
const rows = (card: Card) => [...root(card).querySelectorAll<HTMLButtonElement>(".list .row")];
const names = (card: Card) => rows(card).map((r) => r.querySelector(".name")?.textContent?.trim());
const counts = (card: Card) => rows(card).map((r) => r.querySelector(".count")?.textContent?.trim());
const toggle = (card: Card) => root(card).querySelector<BnSegmented>("bn-segmented");
const hassOf = (card: Card) => card.hass as MockHass;
const sent = (card: Card, type: string) => hassOf(card).mockLog.messages.filter((m) => m.type === type);
const moreButton = (card: Card) => root(card).querySelector<HTMLButtonElement>(".more");

async function choosePeriod(card: Card, period: string): Promise<void> {
  const seg = toggle(card);
  const index = ["today", "week", "all"].indexOf(period);
  seg?.shadowRoot?.querySelectorAll<HTMLButtonElement>("button")[index]?.click();
  await settle(card);
}

async function chooseSort(card: Card, sort: string): Promise<void> {
  root(card).querySelector<HTMLButtonElement>(".sort")?.click();
  await card.updateComplete;
  root(card).querySelector<HTMLButtonElement>(`.menu [data-sort="${sort}"]`)?.click();
  await card.updateComplete;
}

/** Replace the store state the way an update event does. */
async function setSnapshot(card: Card, change: (s: Snapshot) => Snapshot): Promise<void> {
  const internal = card as unknown as { storeState: { snapshot: Snapshot } };
  internal.storeState = { ...internal.storeState, snapshot: change(internal.storeState.snapshot) };
  await card.updateComplete;
}

/** The 21 species of the week, as a day list with hourly counts. */
function twentyOneToday(): SpeciesStats[] {
  return buildSpecies("week").species.map((r, i) => ({
    ...r,
    count: 60 - i * 2,
    hourly_counts: Array.from({ length: 24 }, (_, h) => ((h + i) % 5 === 0 ? i + 1 : 0)),
  }));
}

describe("birdnet-go-species-card: registration and config", () => {
  it("replaces the placeholder and is in the card picker", () => {
    expect(customElements.get("birdnet-go-species-card")).toBe(BirdnetGoSpeciesCard);
    const entry = window.customCards?.find((c) => c.type === "birdnet-go-species-card");
    expect(entry?.name).toBe("BirdNET-Go species");
    expect(BirdnetGoSpeciesCard.getStubConfig()).toEqual({ type: "custom:birdnet-go-species-card" });
  });

  it("validates options with readable errors and ignores unknown keys", () => {
    const card = document.createElement("birdnet-go-species-card");
    const base = { type: "custom:birdnet-go-species-card" };
    expect(() => card.setConfig({ ...base, period: "month" })).toThrow("period must be today, week or all");
    expect(() => card.setConfig({ ...base, sort: "size" })).toThrow("sort must be count, recent, name or confidence");
    expect(() => card.setConfig({ ...base, rows: 51 })).toThrow("rows must be a whole number from 0 to 50");
    expect(() => card.setConfig({ ...base, rows: -1 })).toThrow("rows");
    expect(() => card.setConfig({ ...base, rows: 1.5 })).toThrow("rows");
    expect(() => card.setConfig({ ...base, show_images: "no" })).toThrow("show_images must be true or false");
    expect(() => card.setConfig({ ...base, show_heat_strip: 0 })).toThrow("show_heat_strip");
    expect(() => card.setConfig({ ...base, show_period_toggle: null })).toThrow("show_period_toggle");
    expect(() => card.setConfig({ ...base, rows: 0, future_option: 1 })).not.toThrow();
    expect(card.getGridOptions()).toEqual({ columns: 12, min_columns: 6, rows: "auto" });
    expect(card.getCardSize()).toBeGreaterThan(2);
  });
});

describe("birdnet-go-species-card: states", () => {
  it("shows skeleton rows while loading", async () => {
    const card = await mount("loading", { rows: 5 });
    expect(card.viewState).toBe("loading");
    expect(root(card).querySelectorAll(".sk-row")).toHaveLength(5);
    expect(root(card).querySelector(".bn-title")?.textContent).toBe("Species");
  });

  it("lists today's species from the store with photo, names, ribbon, bar and count", async () => {
    const card = await mount();
    expect(card.viewState).toBe("ready");
    // Most detections first; equal counts by name.
    const expected = [...SPECIES_SEEDS].sort((a, b) => b.count - a.count || a.common.localeCompare(b.common));
    expect(names(card)).toEqual(expected.map((s) => s.common));
    expect(counts(card)).toEqual(expected.map((s) => String(s.count)));
    const first = rows(card)[0] as HTMLButtonElement;
    expect(first.querySelector(".sci")?.textContent).toBe("Corvus brachyrhynchos");
    expect(first.querySelector("bn-species-image")).not.toBeNull();
    const ribbon = first.querySelector<BnDayRibbon>("bn-day-ribbon");
    expect(ribbon?.counts).toEqual(SPECIES_SEEDS[0]?.hourly);
    expect(first.querySelector<HTMLElement>(".fill")?.style.width).toBe("100.0%");
    expect(rows(card)[1]?.querySelector<HTMLElement>(".fill")?.style.width).toBe("62.5%");
    expect(first.getAttribute("aria-label")).toBe("American Crow, 48 detections");
    // Today needs no command.
    expect(sent(card, "birdnet_go/species")).toHaveLength(0);
  });

  it("marks new species with a badge", async () => {
    const card = await mount();
    const flycatcher = rows(card).find((r) => r.textContent?.includes("Ash-throated Flycatcher"));
    expect(flycatcher?.querySelector("bn-badge")).not.toBeNull();
    expect(flycatcher?.getAttribute("aria-label")).toBe("Ash-throated Flycatcher, new, 5 detections");
    expect(rows(card)[0]?.querySelector("bn-badge")).toBeNull();
  });

  it("shows the empty line and offers this week when today is empty", async () => {
    const card = await mount("empty");
    expect(rows(card)).toHaveLength(0);
    expect(root(card).querySelector(".list-message")?.textContent).toContain("No birds heard yet today");
    // The fixture's empty state has no week either, so no button.
    expect(root(card).querySelector(".list-message button")).toBeNull();
    await setSnapshot(card, (s) => ({ ...s, summary: { ...s.summary, detections_week: 40 } }));
    const button = root(card).querySelector<HTMLButtonElement>(".list-message button");
    expect(button?.textContent?.trim()).toBe("Show this week");
    button?.click();
    await settle(card);
    expect(toggle(card)?.value).toBe("week");
    expect(root(card).querySelector(".list-message")?.textContent).toContain("No detections in this period");
    // The toggle stays in the empty state.
    expect(toggle(card)).not.toBeNull();
  });

  it("keeps the last list dimmed under the offline notice", async () => {
    const card = await mount("offline");
    expect(card.viewState).toBe("offline");
    expect(root(card).querySelector(".bn-notice")?.textContent).toContain("BirdNET-Go is offline");
    expect(root(card).querySelector(".bn-stale .list")).not.toBeNull();
    expect(rows(card).length).toBe(8);
  });

  it("shows the shared error state", async () => {
    const card = await mount("error");
    expect(card.viewState).toBe("error");
    expect(root(card).querySelector(".bn-message")?.textContent).toContain(
      "Something went wrong loading BirdNET-Go data.",
    );
    expect(toggle(card)).toBeNull();
  });

  it("hides photos and the heat strip when configured", async () => {
    const card = await mount("ready", { show_images: false, show_heat_strip: false });
    expect(root(card).querySelector(".list")?.getAttribute("data-images")).toBe("off");
    expect(root(card).querySelector(".list")?.getAttribute("data-strip")).toBe("off");
    expect(root(card).querySelector(".row bn-species-image")).toBeNull();
    expect(root(card).querySelector(".row bn-day-ribbon")).toBeNull();
  });

  it("moves the controls into the content when the title is hidden", async () => {
    const card = await mount("ready", { title: "" });
    expect(root(card).querySelector(".bn-header")).toBeNull();
    expect(root(card).querySelector(".toolbar bn-segmented")).not.toBeNull();
    expect(root(card).querySelector(".toolbar .sort")).not.toBeNull();
  });

  it("hides the period toggle when show_period_toggle is false", async () => {
    const card = await mount("ready", { show_period_toggle: false, period: "week" });
    expect(toggle(card)).toBeNull();
    expect(root(card).querySelector(".sort")).not.toBeNull();
    expect(rows(card)[0]?.querySelector(".count")?.textContent).toBe("552");
  });
});

describe("birdnet-go-species-card: rows and show all", () => {
  it("limits rows and expands to all with Show all", async () => {
    const card = await mount("ready", { rows: 3 });
    expect(rows(card)).toHaveLength(3);
    expect(moreButton(card)?.textContent?.trim()).toBe("Show all 8 species");
    moreButton(card)?.click();
    await card.updateComplete;
    expect(rows(card)).toHaveLength(8);
    expect(moreButton(card)?.textContent?.trim()).toBe("Show fewer");
    expect(moreButton(card)?.getAttribute("aria-expanded")).toBe("true");
    moreButton(card)?.click();
    await card.updateComplete;
    expect(rows(card)).toHaveLength(3);
  });

  it("shows every species and no button with rows: 0, or when the list fits", async () => {
    const all = await mount("ready", { rows: 0 });
    expect(rows(all)).toHaveLength(8);
    expect(moreButton(all)).toBeNull();
    const fits = await mount("ready", { rows: 8 });
    expect(moreButton(fits)).toBeNull();
  });

  it("renders 21 species today in one list, each with its ribbon and no inner scroller", async () => {
    const card = await mount("ready", { rows: 0 });
    await setSnapshot(card, (s) => ({ ...s, species_today: twentyOneToday() }));
    expect(rows(card)).toHaveLength(21);
    expect(root(card).querySelectorAll(".row bn-day-ribbon")).toHaveLength(21);
    // The count column is sized to the widest count.
    expect((root(card).querySelector(".list") as HTMLElement).style.getPropertyValue("--count-w")).toBe("2ch");
    for (const el of root(card).querySelectorAll<HTMLElement>("*")) {
      expect(el.style.overflowX).not.toBe("auto");
    }
  });
});

describe("birdnet-go-species-card: periods", () => {
  it("fetches the week when chosen and shows week counts and last heard", async () => {
    const card = await mount();
    clearCommandCache(card.hass as MockHass);
    await choosePeriod(card, "week");
    const requests = sent(card, "birdnet_go/species");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ type: "birdnet_go/species", period: "week" });
    expect(toggle(card)?.value).toBe("week");
    moreButton(card)?.click();
    await card.updateComplete;
    expect(rows(card)).toHaveLength(21);
    expect(counts(card).slice(0, 3)).toEqual(["552", "301", "214"]);
    // Week rows show when the species was last heard instead of the ribbon.
    expect(root(card).querySelector(".row bn-day-ribbon")).toBeNull();
    expect(rows(card)[0]?.querySelector(".last bn-relative-time")).not.toBeNull();
    const raven = rows(card).find((r) => r.textContent?.includes(WEEK_ONLY_SEEDS[0]?.common ?? "-"));
    expect(raven?.getAttribute("aria-label")).toContain("Last heard yesterday");
    // New this week.
    const solitaire = rows(card).find((r) => r.textContent?.includes("Townsend's Solitaire"));
    expect(solitaire?.querySelector("bn-badge")).not.toBeNull();
  });

  it("fetches all time, and goes back to today's live list without a request", async () => {
    const card = await mount("ready", { rows: 3 });
    clearCommandCache(card.hass as MockHass);
    await choosePeriod(card, "all");
    expect(sent(card, "birdnet_go/species").at(-1)).toMatchObject({ period: "all" });
    expect(counts(card)).toEqual(["20,478", "10,123", "6,012"]);
    await choosePeriod(card, "today");
    expect(counts(card)).toEqual(["48", "30", "24"]);
    expect(sent(card, "birdnet_go/species")).toHaveLength(1);
  });

  it("starts on the configured period", async () => {
    const card = await mount("ready", { period: "all", rows: 2 });
    expect(toggle(card)?.value).toBe("all");
    expect(counts(card)).toEqual(["20,478", "10,123"]);
  });

  it("keeps the previous list dimmed while another period loads", async () => {
    let release: () => void = () => {};
    const card = await mount("ready", {}, {}, (hass) => {
      const original = hass.callWS;
      hass.callWS = (<T>(message: HassMessage) =>
        message.type === "birdnet_go/species"
          ? new Promise<T>((resolve) => {
              release = () => resolve(original<T>(message));
            })
          : original<T>(message)) as typeof hass.callWS;
    });
    clearCommandCache(card.hass as MockHass);
    await choosePeriod(card, "week");
    const list = root(card).querySelector(".list");
    expect(list?.hasAttribute("data-loading")).toBe(true);
    expect(list?.getAttribute("aria-busy")).toBe("true");
    expect(counts(card)[0]).toBe("48");
    release();
    await settle(card);
    expect(root(card).querySelector(".list")?.hasAttribute("data-loading")).toBe(false);
    expect(counts(card)[0]).toBe("552");
  });

  it("shows a failure line with Try again when the command fails, then recovers", async () => {
    let fail = true;
    const card = await mount("ready", {}, {}, (hass) => {
      const original = hass.callWS;
      hass.callWS = (<T>(message: HassMessage) =>
        message.type === "birdnet_go/species" && fail
          ? Promise.reject({ code: "unavailable", message: "down" })
          : original<T>(message)) as typeof hass.callWS;
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    clearCommandCache(card.hass as MockHass);
    await choosePeriod(card, "week");
    const message = root(card).querySelector(".list-message");
    expect(message?.textContent).toContain("Could not load this period");
    expect(toggle(card)).not.toBeNull();
    fail = false;
    message?.querySelector("button")?.click();
    await settle(card);
    expect(counts(card)[0]).toBe("552");
  });

  it("fetches the week again when the week total changes, at most once a minute", async () => {
    const card = await mount("ready", { period: "week" });
    clearCommandCache(card.hass as MockHass);
    const internal = card as unknown as { remote: Record<string, { fetchedAt: number }> };
    const before = sent(card, "birdnet_go/species").length;
    // Unchanged total: nothing.
    await setSnapshot(card, (s) => ({ ...s }));
    expect(sent(card, "birdnet_go/species")).toHaveLength(before);
    // Changed total within the minute: waits.
    await setSnapshot(card, (s) => ({ ...s, summary: { ...s.summary, detections_week: 1543 } }));
    expect(sent(card, "birdnet_go/species")).toHaveLength(before);
    // A minute later: fetched again.
    const week = internal.remote.week as { fetchedAt: number };
    week.fetchedAt -= REFETCH_MIN_MS;
    await setSnapshot(card, (s) => ({ ...s, summary: { ...s.summary, detections_week: 1544 } }));
    expect(sent(card, "birdnet_go/species")).toHaveLength(before + 1);
    // The species total does not concern the week.
    (internal.remote.week as { fetchedAt: number }).fetchedAt -= REFETCH_MIN_MS;
    await settle(card);
    await setSnapshot(card, (s) => ({ ...s, summary: { ...s.summary, species_total: 99 } }));
    expect(sent(card, "birdnet_go/species")).toHaveLength(before + 1);
  });

  it("labels All time as All when the card is narrow, with the full accessible name", async () => {
    const card = await mount();
    (card as unknown as { narrow: boolean }).narrow = true;
    await card.updateComplete;
    const option = toggle(card)?.options[2];
    expect(option).toEqual({ value: "all", label: "All", ariaLabel: "All time" });
  });
});

describe("birdnet-go-species-card: sorting", () => {
  it("sorts by count, recent, name and confidence, with name as tie-break", async () => {
    const card = await mount("ready", { rows: 0 });
    expect(names(card).slice(0, 2)).toEqual(["American Crow", "House Finch"]);
    // Equal counts (5) fall back to the name.
    expect(names(card).slice(-2)).toEqual(["Ash-throated Flycatcher", "Song Sparrow"]);

    await chooseSort(card, "name");
    expect(names(card)).toEqual([...SPECIES_SEEDS.map((s) => s.common)].sort((a, b) => a.localeCompare(b)));

    await chooseSort(card, "confidence");
    expect(names(card).slice(0, 1)).toEqual(["Canyon Wren"]);
    expect(names(card).at(-1)).toBe("Song Sparrow");

    await chooseSort(card, "recent");
    const s = (card as unknown as { snapshot: Snapshot }).snapshot;
    const expected = [...s.species_today]
      .sort(
        (a, b) =>
          new Date(b.last_heard ?? 0).getTime() - new Date(a.last_heard ?? 0).getTime() ||
          a.species.common_name.localeCompare(b.species.common_name),
      )
      .map((r) => r.species.common_name);
    expect(names(card)).toEqual(expected);
    // The bar always encodes the count.
    const crow = rows(card).find((r) => r.textContent?.includes("American Crow"));
    expect(crow?.querySelector<HTMLElement>(".fill")?.style.width).toBe("100.0%");
  });

  it("starts with the configured sort and marks it in the menu", async () => {
    const card = await mount("ready", { sort: "name" });
    expect(names(card)[0]).toBe("Abert's Towhee");
    root(card).querySelector<HTMLButtonElement>(".sort")?.click();
    await card.updateComplete;
    expect(root(card).querySelector(".sort")?.getAttribute("aria-expanded")).toBe("true");
    const checked = root(card).querySelector('.menu [aria-checked="true"]');
    expect(checked?.textContent?.trim()).toBe("Name");
    expect([...root(card).querySelectorAll(".menu [role='menuitemradio']")].map((b) => b.textContent?.trim())).toEqual([
      "Most detections",
      "Most recent",
      "Name",
      "Highest confidence",
    ]);
  });

  it("closes the menu with Escape and moves with the arrow keys", async () => {
    const card = await mount();
    const button = root(card).querySelector<HTMLButtonElement>(".sort");
    button?.click();
    await card.updateComplete;
    const menu = root(card).querySelector<HTMLElement>(".menu") as HTMLElement;
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await card.updateComplete;
    expect(button?.getAttribute("aria-expanded")).toBe("false");
  });

  it("sortSpecies does not change its input", () => {
    const input = buildSpecies("week").species;
    const copy = [...input];
    sortSpecies(input, "name", "en");
    expect(input).toEqual(copy);
  });
});

describe("birdnet-go-species-card: dialog and editor", () => {
  it("opens the species dialog when a row is pressed", async () => {
    const card = await mount();
    rows(card)[1]?.click();
    await settle(card, 30);
    const dialog = document.querySelector("birdnet-go-species-dialog");
    expect(dialog).not.toBeNull();
    expect((dialog as unknown as { params: { scientificName: string } }).params.scientificName).toBe(
      "Haemorhous mexicanus",
    );
  });

  it("has a visual editor for every option", async () => {
    const editor = (await BirdnetGoSpeciesCard.getConfigElement()) as BirdnetGoSpeciesCardEditor;
    const hass = createMockHass({ snapshotDelayMs: 0, liveIntervalMs: 0 });
    editor.hass = hass;
    editor.setConfig({ type: "custom:birdnet-go-species-card" });
    document.body.append(editor);
    mounted.push(editor);
    await editor.updateComplete;
    const schema = (editor as unknown as { schema: (c: unknown) => HaFormSchema[] }).schema({
      type: "custom:birdnet-go-species-card",
    });
    const fieldNames = (list: readonly HaFormSchema[]): string[] =>
      list.flatMap((f) => ("schema" in f ? fieldNames(f.schema) : [f.name]));
    expect(fieldNames(schema)).toEqual(
      expect.arrayContaining(["title", "period", "sort", "show_period_toggle", "rows", "show_images", "show_heat_strip"]),
    );
    const label = (editor as unknown as { computeLabel: (f: { name: string }) => string }).computeLabel;
    expect(label({ name: "rows" })).toBe('Rows before "Show all"');
    expect(label({ name: "period" })).toBe("Period shown first");
  });
});
