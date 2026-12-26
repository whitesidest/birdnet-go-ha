import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../species/dialog", () => ({ showSpeciesDialog: vi.fn() }));

import "./index";
import { showSpeciesDialog } from "../species/dialog";
import { BirdnetGoActivityCard } from "./activity-card";
import type { BirdnetGoActivityCardEditor } from "./activity-editor";
import type { BirdnetGoActivityDayChart } from "./day-chart";
import type { BirdnetGoActivityWeekChart } from "./week-chart";
import { defineHaStubs } from "../../demo/ha-stubs";
import { createMockHass, type DemoScenario, type MockHassOptions } from "../../demo/mock-hass";
import type { Snapshot } from "../../types/contract";
import type { HaFormSchema, HassMessage } from "../../types/ha";
import { clearCommandCache } from "../../data/commands";
import type { BnState } from "../../components/bn-state";

defineHaStubs();

type Card = BirdnetGoActivityCard;
type Hass = ReturnType<typeof createMockHass>;

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
  vi.mocked(showSpeciesDialog).mockClear();
});

const settle = async (card: Card, ms = 20) => {
  await new Promise((r) => setTimeout(r, ms));
  await card.updateComplete;
  const day = dayChart(card);
  if (day) await day.updateComplete;
  const week = weekChart(card);
  if (week) await week.updateComplete;
};

async function mount(
  scenario: DemoScenario = "ready",
  config: Record<string, unknown> = {},
  options: MockHassOptions = {},
  patch?: (hass: Hass) => void,
): Promise<Card> {
  const card = document.createElement("birdnet-go-activity-card");
  card.setConfig({ type: "custom:birdnet-go-activity-card", ...config });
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
const dayChart = (card: Card) => root(card).querySelector("birdnet-go-activity-day-chart") as BirdnetGoActivityDayChart | null;
const weekChart = (card: Card) =>
  root(card).querySelector("birdnet-go-activity-week-chart") as BirdnetGoActivityWeekChart | null;
const dayRoot = (card: Card) => dayChart(card)?.shadowRoot as ShadowRoot;
const weekRoot = (card: Card) => weekChart(card)?.shadowRoot as ShadowRoot;
const snapshotOf = (card: Card) => (card as unknown as { snapshot: Snapshot }).snapshot;
const messages = (card: Card, type: string) =>
  (card.hass as Hass).mockLog.messages.filter((m: HassMessage) => m.type === type);
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const rowNames = (card: Card) => [...dayRoot(card).querySelectorAll(".species .name")].map((n) => text(n));

describe("birdnet-go-activity-card: registration and config", () => {
  it("replaces the placeholder and is in the card picker", () => {
    expect(customElements.get("birdnet-go-activity-card")).toBe(BirdnetGoActivityCard);
    const entry = window.customCards?.find((c) => c.type === "birdnet-go-activity-card");
    expect(entry?.name).toBe("BirdNET-Go activity");
    expect(BirdnetGoActivityCard.getStubConfig()).toEqual({ type: "custom:birdnet-go-activity-card" });
  });

  it("validates options with readable errors and ignores unknown keys", () => {
    const card = document.createElement("birdnet-go-activity-card");
    const base = { type: "custom:birdnet-go-activity-card" };
    expect(() => card.setConfig({ ...base, view: "month" })).toThrow("view must be day or week");
    expect(() => card.setConfig({ ...base, rows: 21 })).toThrow("rows must be a whole number from 0 to 20");
    expect(() => card.setConfig({ ...base, rows: 1.5 })).toThrow("rows");
    expect(() => card.setConfig({ ...base, days: 10 })).toThrow("days must be 7, 14 or 30");
    expect(() => card.setConfig({ ...base, show_sun: "no" })).toThrow("show_sun must be true or false");
    expect(() => card.setConfig({ ...base, show_view_toggle: 0 })).toThrow("show_view_toggle");
    expect(() => card.setConfig({ ...base, days: 30, rows: 0, future_option: 1 })).not.toThrow();
    expect(card.getGridOptions()).toEqual({ columns: 12, min_columns: 6, rows: "auto" });
  });
});

describe("birdnet-go-activity-card: day view", () => {
  it("shows today's totals, sun markers and the first rows by count", async () => {
    const card = await mount();
    expect(card.viewState).toBe("ready");
    const s = snapshotOf(card);
    expect(text(root(card).querySelector(".bn-title"))).toBe("Activity");
    expect(text(root(card).querySelector(".date"))).toMatch(/^Today, December|^Today, \w+ \d+/);
    expect(text(root(card).querySelector(".total"))).toBe(`${s.summary.detections_today} detections`);
    expect(rowNames(card)).toEqual(["American Crow", "House Finch", "Abert's Towhee", "Canyon Wren", "Green-winged Teal", "Black Phoebe"]);
    // 24 total columns, the tallest labelled with its value.
    expect(dayRoot(card).querySelectorAll(".totals .col")).toHaveLength(24);
    const peak = Math.max(...s.activity.hourly_today);
    expect(text(dayRoot(card).querySelector(".peak"))).toBe(String(peak));
    // Sunrise and sunset in the user's clock format.
    const sun = [...dayRoot(card).querySelectorAll(".sun-label")].map((el) => el.getAttribute("aria-label"));
    expect(sun).toEqual(["Sunrise 7:00 AM", "Sunset 6:00 PM"]);
    expect(dayRoot(card).querySelectorAll(".night")).toHaveLength(2);
    expect(dayRoot(card).querySelectorAll(".sun-line")).toHaveLength(2);
    // Hour axis at 0/3/6/…; width decides which are visible.
    expect([...dayRoot(card).querySelectorAll(".tick")].map((t) => text(t)).slice(0, 3)).toEqual(["12 AM", "3 AM", "6 AM"]);
  });

  it("quantises cells over the whole grid and explains the scale in the legend", async () => {
    const card = await mount();
    const crow = dayRoot(card).querySelectorAll(".species")[0] as HTMLElement;
    const steps = [...crow.querySelectorAll(".cell")].map((c) => c.getAttribute("data-step"));
    // Crow: 11, 22, 5, 10 at 6–9 AM; the grid maximum is 22.
    expect(steps.slice(5, 11)).toEqual(["0", "2", "4", "1", "2", "0"]);
    const legend = dayRoot(card).querySelector(".legend");
    expect(legend?.getAttribute("aria-label")).toBe(
      "Colour scale: No detections; 1 to 5 an hour; 6 to 11 an hour; 12 to 16 an hour; 17 to 22 an hour",
    );
    expect(dayRoot(card).querySelectorAll(".swatch")).toHaveLength(5);
  });

  it("limits rows and reveals the rest with Show more", async () => {
    const card = await mount("ready", { rows: 3 });
    expect(rowNames(card)).toHaveLength(3);
    const more = dayRoot(card).querySelector<HTMLButtonElement>(".more button");
    expect(text(more)).toBe("Show 5 more");
    expect(text(dayRoot(card).querySelector(".more .hint"))).toBe("5 more species heard");
    more?.click();
    await settle(card);
    expect(rowNames(card)).toHaveLength(8);
    const fewer = dayRoot(card).querySelector<HTMLButtonElement>(".more button");
    expect(text(fewer)).toBe("Show fewer");
    fewer?.click();
    await settle(card);
    expect(rowNames(card)).toHaveLength(3);
  });

  it("shows the totals strip alone with rows: 0 and without sun markers when switched off", async () => {
    const card = await mount("ready", { rows: 0, show_sun: false });
    expect(dayRoot(card).querySelectorAll(".species")).toHaveLength(0);
    expect(dayRoot(card).querySelector(".legend")).toBeNull();
    expect(dayRoot(card).querySelector(".totals")).not.toBeNull();
    expect(dayRoot(card).querySelector(".sun-label")).toBeNull();
    expect(dayRoot(card).querySelector(".night")).toBeNull();
  });

  it("opens the species dialog from a row, by pointer and by keyboard", async () => {
    const card = await mount();
    const s = snapshotOf(card);
    const house = dayRoot(card).querySelectorAll<HTMLElement>(".species")[1] as HTMLElement;
    house.querySelector<HTMLElement>(".cell")?.click();
    expect(showSpeciesDialog).toHaveBeenCalledWith(card, {
      entryId: s.entry.entry_id,
      scientificName: "Haemorhous mexicanus",
    });

    const grid = dayRoot(card).querySelector<HTMLElement>("[role='grid']") as HTMLElement;
    const key = async (k: string) => {
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      await settle(card, 5);
    };
    await key("ArrowDown");
    await key("Home");
    const focused = dayRoot(card).activeElement as HTMLElement;
    expect(focused?.classList.contains("name")).toBe(true);
    expect(focused.getAttribute("aria-label")).toBe("American Crow, 48 detections. Open species details");
    await key("Enter");
    expect(showSpeciesDialog).toHaveBeenLastCalledWith(card, {
      entryId: s.entry.entry_id,
      scientificName: "Corvus brachyrhynchos",
    });
  });

  it("is one tab stop with arrow keys between cells and spoken labels", async () => {
    const card = await mount();
    const root2 = dayRoot(card);
    const stops = [...root2.querySelectorAll("[role='grid'] [tabindex='0']")];
    expect(stops).toHaveLength(1);
    const grid = root2.querySelector<HTMLElement>("[role='grid']") as HTMLElement;
    expect(grid.getAttribute("aria-label")).toMatch(/^Detections by hour for today\. Busiest hour 7 to 8 AM with 43\.$/);
    const press = async (k: string) => {
      grid.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      await settle(card, 5);
    };
    for (let i = 0; i < 7; i++) await press("ArrowRight");
    expect((root2.activeElement as HTMLElement).getAttribute("aria-label")).toBe("7 to 8 AM: 43 detections");
    await press("ArrowDown");
    expect((root2.activeElement as HTMLElement).getAttribute("aria-label")).toBe("American Crow, 7 to 8 AM: 22 detections");
    await press("End");
    expect((root2.activeElement as HTMLElement).dataset.c).toBe("23");
    expect([...root2.querySelectorAll("[role='grid'] [tabindex='0']")]).toHaveLength(1);
    // The same numbers in a hidden table.
    const table = root2.querySelector(".sr-only > table");
    expect(table?.querySelectorAll("tbody tr")).toHaveLength(7);
    expect(table?.querySelectorAll("thead th")).toHaveLength(26);
  });

  it("steps back a day through birdnet_go/activity/day and not past today", async () => {
    const card = await mount();
    const [prev, next] = [...root(card).querySelectorAll<HTMLButtonElement>(".step")];
    expect(next?.disabled).toBe(true);
    prev?.click();
    await settle(card, 30);
    const calls = messages(card, "birdnet_go/activity/day");
    expect(calls).toHaveLength(1);
    const today = snapshotOf(card).summary.date;
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    expect(calls[0]).toMatchObject({ date: yesterday, entry_id: snapshotOf(card).entry.entry_id });
    expect(text(root(card).querySelector(".date"))).toMatch(/^Yesterday, /);
    expect(dayChart(card)?.day?.date).toBe(yesterday);
    const nextButton = root(card).querySelectorAll<HTMLButtonElement>(".step")[1];
    expect(nextButton?.disabled).toBe(false);
    nextButton?.click();
    await settle(card);
    expect(text(root(card).querySelector(".date"))).toMatch(/^Today, /);
  });

  it("keeps the previous chart dimmed while another date loads", async () => {
    let release: (() => void) | undefined;
    const card = await mount("ready", {}, {}, (hass) => {
      const original = hass.callWS.bind(hass);
      hass.callWS = (<T>(m: HassMessage) =>
        m.type === "birdnet_go/activity/day"
          ? new Promise<T>((resolve) => {
              release = () => resolve(original(m) as unknown as T);
            })
          : original<T>(m)) as typeof hass.callWS;
    });
    clearCommandCache(card.hass as Hass);
    root(card).querySelector<HTMLButtonElement>(".step")?.click();
    await settle(card);
    const chart = root(card).querySelector(".chart");
    expect(chart?.hasAttribute("data-loading")).toBe(true);
    expect(chart?.getAttribute("aria-busy")).toBe("true");
    expect(dayChart(card)?.day?.date).toBe(snapshotOf(card).summary.date);
    release?.();
    await settle(card, 30);
    expect(root(card).querySelector(".chart")?.hasAttribute("data-loading")).toBe(false);
  });

  it("says when a day could not be loaded and keeps the stepper usable", async () => {
    let fail = true;
    const card = await mount("ready", {}, {}, (hass) => {
      const original = hass.callWS.bind(hass);
      hass.callWS = (<T>(m: HassMessage) =>
        m.type === "birdnet_go/activity/day" && fail
          ? Promise.reject({ code: "unavailable", message: "down" })
          : original<T>(m)) as typeof hass.callWS;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    root(card).querySelectorAll<HTMLButtonElement>(".step")[0]?.click();
    root(card).querySelectorAll<HTMLButtonElement>(".step")[0]?.click();
    await settle(card, 30);
    const state = root(card).querySelector<BnState>("bn-state[kind='error']");
    expect(state?.heading).toBe("Could not load this day");
    expect(root(card).querySelectorAll<HTMLButtonElement>(".step")[1]?.disabled).toBe(false);
    fail = false;
    state?.querySelector("button")?.click();
    await settle(card, 30);
    expect(root(card).querySelector("bn-state[kind='error']")).toBeNull();
    expect(dayChart(card)).not.toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});

describe("birdnet-go-activity-card: week view", () => {
  it("draws the last 7 days from the snapshot, labels the highest and today, and opens a day", async () => {
    const card = await mount("ready", { view: "week" });
    expect(messages(card, "birdnet_go/activity/range")).toHaveLength(0);
    const s = snapshotOf(card);
    const total = s.activity.days.reduce((sum, d) => sum + d.count, 0);
    expect(text(root(card).querySelector(".range-label"))).toBe("Last 7 days");
    expect(text(root(card).querySelector(".total"))).toBe(`${total.toLocaleString("en")} detections`);
    const cols = [...weekRoot(card).querySelectorAll<HTMLElement>(".col")];
    expect(cols).toHaveLength(7);
    expect([...weekRoot(card).querySelectorAll(".value")].map((v) => text(v))).toEqual(["296", String(s.activity.days[6]?.count)]);
    expect(text(weekRoot(card).querySelector(".day[data-today]"))).toBe("Today");
    expect(cols[6]?.getAttribute("tabindex")).toBe("0");
    expect(cols[6]?.getAttribute("aria-label")).toBe(`Today: ${s.activity.days[6]?.count} detections. Show this day`);
    expect(weekRoot(card).querySelector("[role='grid']")?.getAttribute("aria-label")).toMatch(/^Detections per day, last 7 days\. Busiest day /);

    cols[1]?.click();
    await settle(card, 30);
    expect(dayChart(card)?.day?.date).toBe(s.activity.days[1]?.date);
    expect(root(card).querySelector("bn-segmented")?.value).toBe("day");
  });

  it("loads 14 or 30 days through birdnet_go/activity/range and thins the labels", async () => {
    const card = await mount("ready", { view: "week", days: 30 });
    await settle(card, 30);
    const calls = messages(card, "birdnet_go/activity/range");
    expect(calls[0]).toMatchObject({ days: 30 });
    const labels = [...weekRoot(card).querySelectorAll<HTMLElement>(".day")];
    expect(labels).toHaveLength(30);
    expect(labels.filter((l) => l.hasAttribute("data-medium"))).toHaveLength(6);
    expect(labels.filter((l) => l.hasAttribute("data-wide"))).toHaveLength(15);
    expect(text(root(card).querySelector(".range-label"))).toBe("Last 30 days");
  });

  it("switches view with the toggle, and hides the toggle when asked", async () => {
    const card = await mount();
    const toggle = root(card).querySelector("bn-segmented");
    toggle?.dispatchEvent(new CustomEvent("value-changed", { detail: { value: "week" } }));
    await settle(card);
    expect(weekChart(card)).not.toBeNull();
    const plain = await mount("ready", { show_view_toggle: false });
    expect(root(plain).querySelector("bn-segmented")).toBeNull();
    const untitled = await mount("ready", { title: "" });
    expect(root(untitled).querySelector(".bn-title")).toBeNull();
    expect(root(untitled).querySelector(".toggle-row bn-segmented")).not.toBeNull();
  });
});

describe("birdnet-go-activity-card: states", () => {
  it("keeps the frame on an empty day and says what will fill it", async () => {
    const card = await mount("empty");
    expect(card.viewState).toBe("empty");
    expect(root(card).querySelector(".stepper")).not.toBeNull();
    expect(dayRoot(card).querySelector(".axis")).not.toBeNull();
    expect(dayRoot(card).querySelectorAll(".sun-label")).toHaveLength(2);
    const empty = dayRoot(card).querySelector("bn-state");
    expect(empty?.heading).toBe("No detections yet today");
    expect(empty?.message).toContain("BirdNET-Go is listening");
    expect(dayRoot(card).querySelector(".legend")).toBeNull();
  });

  it("names the date on an empty past day, and the range on an empty week", async () => {
    const card = await mount("empty", { view: "week" });
    expect(weekRoot(card).querySelector("bn-state")?.heading).toBe("No detections in the last 7 days");
    expect(weekRoot(card).querySelectorAll(".day")).toHaveLength(7);

    const past = await mount("ready", {}, {}, (hass) => {
      const original = hass.callWS.bind(hass);
      hass.callWS = (<T>(m: HassMessage) =>
        m.type === "birdnet_go/activity/day"
          ? Promise.resolve({
              date: (m as unknown as { date: string }).date,
              total: 0,
              hourly_totals: Array(24).fill(0),
              species: [],
              sun: null,
            } as unknown as T)
          : original<T>(m)) as typeof hass.callWS;
    });
    clearCommandCache(past.hass as Hass);
    for (let i = 0; i < 3; i++) root(past).querySelector<HTMLButtonElement>(".step")?.click();
    await settle(past, 30);
    expect(dayRoot(past).querySelector("bn-state")?.heading).toMatch(/^No detections on \w+day, /);
    expect(dayRoot(past).querySelector(".sun-label")).toBeNull();
  });

  it("shows a skeleton with the configured rows while loading", async () => {
    const card = await mount("loading", { rows: 4 });
    expect(card.viewState).toBe("loading");
    expect(root(card).querySelector("[aria-busy='true']")).not.toBeNull();
    expect(root(card).querySelectorAll(".sk-row")).toHaveLength(4);
    expect(root(card).querySelector("bn-segmented")).not.toBeNull();
  });

  it("dims the last content when offline and shows the shared error when the store fails", async () => {
    const offline = await mount("offline");
    expect(offline.viewState).toBe("offline");
    expect(root(offline).querySelector(".bn-stale birdnet-go-activity-day-chart")).not.toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = await mount("error");
    expect(error.viewState).toBe("error");
    expect(root(error).querySelector(".bn-message")?.textContent).toContain("Something went wrong");
    expect(warn).toHaveBeenCalled();
  });

  it("works in guest mode, which has no source labels to hide", async () => {
    const card = await mount("guest");
    expect(card.viewState).toBe("ready");
    expect(rowNames(card)).toHaveLength(6);
  });
});

describe("birdnet-go-activity-card-editor", () => {
  class FakeHaForm extends HTMLElement {
    hass?: unknown;
    data: Record<string, unknown> = {};
    schema: readonly HaFormSchema[] = [];
    computeLabel?: (field: { name: string }) => string;
  }
  if (!customElements.get("ha-form")) customElements.define("ha-form", FakeHaForm);

  const flat = (schema: readonly HaFormSchema[]): HaFormSchema[] =>
    schema.flatMap((f) => ("schema" in f ? flat(f.schema) : [f]));

  it("edits every option and saves days as a number, leaving defaults out", async () => {
    const editor = (await BirdnetGoActivityCard.getConfigElement()) as unknown as BirdnetGoActivityCardEditor;
    editor.setConfig({ type: "custom:birdnet-go-activity-card", days: 14 });
    editor.hass = createMockHass({ snapshotDelayMs: 0, liveIntervalMs: 0 });
    document.body.append(editor);
    mounted.push(editor);
    await new Promise((r) => setTimeout(r, 30));
    await editor.updateComplete;
    const form = editor.shadowRoot?.querySelector("ha-form") as FakeHaForm;
    expect(flat(form.schema).map((f) => f.name)).toEqual(["title", "view", "show_view_toggle", "show_sun", "rows", "days"]);
    expect(form.data).toMatchObject({ view: "day", show_view_toggle: true, rows: 6, days: "14", show_sun: true });
    expect(form.computeLabel?.({ name: "rows" })).toBe("Species rows in the day view");

    const changes: unknown[] = [];
    editor.addEventListener("config-changed", (ev) => changes.push((ev as CustomEvent).detail.config));
    const fire = (value: Record<string, unknown>) =>
      form.dispatchEvent(new CustomEvent("value-changed", { detail: { value }, bubbles: true, composed: true }));
    fire({ view: "week", days: "30", rows: 6, show_sun: true });
    fire({ view: "day", days: "7", rows: 3 });
    expect(changes[0]).toEqual({ type: "custom:birdnet-go-activity-card", view: "week", days: 30 });
    expect(changes[1]).toEqual({ type: "custom:birdnet-go-activity-card", rows: 3 });
  });
});
