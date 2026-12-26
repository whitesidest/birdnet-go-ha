import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./index";
import { meterTone } from "./bn-meter";
import { hasCredit } from "./bn-photo-credit";
import { formatStat } from "./bn-stat-tile";
import { detectionCount, formatClock, formatHourRange } from "./text";
import { mount, shadowText, testHass, unmountAll } from "./test-util";
import type { HomeAssistant } from "../types/ha";

let hass: HomeAssistant;
beforeEach(() => {
  hass = testHass();
});
afterEach(unmountAll);

const crow = { common_name: "American Crow", scientific_name: "Corvus brachyrhynchos" };

describe("text helpers", () => {
  it("pluralises detection counts", () => {
    expect(detectionCount(1, hass)).toBe("1 detection");
    expect(detectionCount(1542, hass)).toBe("1,542 detections");
  });

  it("formats hour ranges for 12- and 24-hour clocks", () => {
    expect(formatHourRange(7, hass)).toBe("7 to 8 AM");
    expect(formatHourRange(11, hass)).toBe("11 AM to 12 PM");
    expect(formatHourRange(23, hass)).toBe("11 PM to 12 AM");
    const h24 = testHass({ time_format: "24" });
    expect(formatHourRange(7, h24)).toBe("07:00 to 08:00");
  });

  it("formats clip times", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(4.9)).toBe("0:04");
    expect(formatClock(91)).toBe("1:31");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});

describe("bn-species-name", () => {
  it("prints the common name over the italic scientific name", async () => {
    const el = await mount("bn-species-name", { species: crow });
    expect(el.shadowRoot?.querySelector(".common")?.textContent?.trim()).toBe("American Crow");
    const scientific = el.shadowRoot?.querySelector(".scientific");
    expect(scientific?.textContent?.trim()).toBe("Corvus brachyrhynchos");
    expect(scientific?.getAttribute("lang")).toBe("la");
    expect(el.getAttribute("size")).toBe("row");
  });

  it("can be a heading and can drop the scientific name", async () => {
    const el = await mount("bn-species-name", { species: crow, size: "hero", headingLevel: 2, hideScientific: true });
    const common = el.shadowRoot?.querySelector(".common");
    expect(common?.getAttribute("role")).toBe("heading");
    expect(common?.getAttribute("aria-level")).toBe("2");
    expect(el.shadowRoot?.querySelector(".scientific")).toBeNull();
  });
});

describe("bn-photo-credit", () => {
  const credit = {
    author: "Demo Photographer",
    license: "CC0 1.0",
    license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
    provider: "avicommons",
  };

  it("names the author and links the license", async () => {
    const el = await mount("bn-photo-credit", { credit });
    expect(shadowText(el)).toBe("Photo: Demo Photographer, CC0 1.0");
    const link = el.shadowRoot?.querySelector("a");
    expect(link?.getAttribute("href")).toBe(credit.license_url);
    expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link?.getAttribute("target")).toBe("_blank");
  });

  it("never renders a link that is not http(s)", async () => {
    const el = await mount("bn-photo-credit", { credit: { ...credit, license_url: "javascript:alert(1)" } });
    expect(el.shadowRoot?.querySelector("a")).toBeNull();
    expect(shadowText(el)).toBe("Photo: Demo Photographer, CC0 1.0");
  });

  it("falls back to the parts it has, and hides itself with none", async () => {
    const onlyLicense = await mount("bn-photo-credit", { credit: { ...credit, author: null } });
    expect(shadowText(onlyLicense)).toBe("Photo: CC0 1.0");
    const onlyProvider = await mount("bn-photo-credit", {
      credit: { author: null, license: null, license_url: null, provider: "wikimedia" },
    });
    expect(shadowText(onlyProvider)).toBe("Photo: wikimedia");
    const none = await mount("bn-photo-credit", { credit: null });
    expect(shadowText(none)).toBe("");
    expect(none.hasAttribute("empty")).toBe(true);
    expect(hasCredit({ author: null, license: null, license_url: null, provider: null })).toBe(false);
  });
});

describe("bn-confidence", () => {
  it("is one figure with the word", async () => {
    const el = await mount("bn-confidence", { value: 0.95 });
    expect(shadowText(el)).toBe("95% confidence");
  });

  it("shows only the figure in a column, and keeps the word for screen readers", async () => {
    const el = await mount("bn-confidence", { value: 0.874, variant: "figure" });
    expect(el.shadowRoot?.querySelector("[aria-hidden='true']")?.textContent).toBe("87%");
    expect(el.shadowRoot?.querySelector(".sr-only")?.textContent).toBe("87% confidence");
  });

  it("shows a dash for an unknown value", async () => {
    const el = await mount("bn-confidence", { value: null });
    expect(shadowText(el)).toBe("– confidence");
  });
});

describe("bn-relative-time", () => {
  it("shows a relative time with the absolute time in its title, and refreshes", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-26T09:44:58-08:00"));
      const el = await mount("bn-relative-time", { datetime: "2026-12-26T09:42:58-08:00" });
      const time = el.shadowRoot?.querySelector("time");
      expect(time?.textContent).toBe("2 minutes ago");
      expect(time?.getAttribute("datetime")).toBe("2026-12-26T09:42:58-08:00");
      expect(time?.getAttribute("title")).toMatch(/Dec 26, 2026/);
      vi.advanceTimersByTime(60_000);
      await el.updateComplete;
      expect(el.shadowRoot?.querySelector("time")?.textContent).toBe("3 minutes ago");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the clock time with format=time", async () => {
    const el = await mount("bn-relative-time", { datetime: new Date(2026, 11, 26, 9, 35).toISOString(), format: "time" });
    expect(el.shadowRoot?.querySelector("time")?.textContent).toBe("9:35 AM");
  });
});

describe("bn-badge", () => {
  it("always carries a word next to its icon", async () => {
    const fresh = await mount("bn-badge");
    expect(shadowText(fresh)).toBe("New");
    expect(fresh.shadowRoot?.querySelector("svg")).not.toBeNull();
    const year = await mount("bn-badge", { kind: "year" });
    expect(shadowText(year)).toBe("New this year");
    const season = await mount("bn-badge", { kind: "season" });
    expect(shadowText(season)).toBe("New this season");
    const custom = await mount("bn-badge", { label: "First of spring" });
    expect(shadowText(custom)).toBe("First of spring");
  });
});

describe("bn-status", () => {
  it("draws an icon per tone and a dot on request", async () => {
    const good = await mount("bn-status", { tone: "good" });
    expect(good.getAttribute("tone")).toBe("good");
    expect(good.shadowRoot?.querySelector(".mark svg")).not.toBeNull();
    const neutral = await mount("bn-status");
    expect(neutral.shadowRoot?.querySelector(".mark .dot")).not.toBeNull();
    const dot = await mount("bn-status", { tone: "good", dot: true });
    expect(dot.shadowRoot?.querySelector(".mark .dot")).not.toBeNull();
    expect(dot.shadowRoot?.querySelector(".mark svg")).toBeNull();
  });
});

describe("bn-meter", () => {
  it("picks its tone from thresholds", () => {
    expect(meterTone(12, 75, 90)).toBe("accent");
    expect(meterTone(75, 75, 90)).toBe("warn");
    expect(meterTone(94, 75, 90)).toBe("bad");
    expect(meterTone(94)).toBe("accent");
    expect(meterTone(null, 75, 90)).toBe("accent");
  });

  it("is a meter with a clamped fill and an optional figure", async () => {
    const el = await mount("bn-meter", { value: 36.1, percent: true, label: "Memory", warn: 75, bad: 90 });
    const track = el.shadowRoot?.querySelector(".track");
    expect(track?.getAttribute("role")).toBe("meter");
    expect(track?.getAttribute("aria-label")).toBe("Memory");
    expect(track?.getAttribute("aria-valuenow")).toBe("36.1");
    expect(el.shadowRoot?.querySelector<HTMLElement>(".fill")?.style.width).toBe("36.10%");
    expect(el.shadowRoot?.querySelector(".figure")?.textContent?.trim()).toBe("36%");
    expect(el.shadowRoot?.querySelector(".figure svg")).toBeNull();

    const over = await mount("bn-meter", { value: 140 });
    expect(over.shadowRoot?.querySelector<HTMLElement>(".fill")?.style.width).toBe("100.00%");
    expect(over.shadowRoot?.querySelector(".figure")).toBeNull();
  });

  it("pairs a status colour with an icon and a spoken word", async () => {
    const el = await mount("bn-meter", { value: 94, percent: true, warn: 75, bad: 90 });
    expect(el.shadowRoot?.querySelector(".fill")?.getAttribute("data-tone")).toBe("bad");
    expect(el.shadowRoot?.querySelector(".figure svg")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".track")?.getAttribute("aria-valuetext")).toBe("94%, critical");
  });

  it("draws an empty track for an unknown value", async () => {
    const el = await mount("bn-meter", { value: null });
    expect(el.shadowRoot?.querySelector<HTMLElement>(".fill")?.style.width).toBe("0.00%");
    expect(el.shadowRoot?.querySelector(".track")?.hasAttribute("aria-valuenow")).toBe(false);
  });
});

describe("bn-level-meter", () => {
  const inner = (el: Element) => el.shadowRoot?.querySelector("bn-meter");

  it("shows the level as a figure and eases", async () => {
    const el = await mount("bn-level-meter", { level: 34 });
    await inner(el)?.updateComplete;
    expect(inner(el)?.live).toBe(true);
    expect(shadowText(inner(el) as Element)).toBe("34");
  });

  it("says Clipping in the error colour", async () => {
    const el = await mount("bn-level-meter", { level: 97, clipping: true });
    await inner(el)?.updateComplete;
    expect(shadowText(inner(el) as Element)).toBe("Clipping");
    expect(inner(el)?.shadowRoot?.querySelector(".fill")?.getAttribute("data-tone")).toBe("bad");
  });

  it("says Level unavailable over an empty track", async () => {
    const el = await mount("bn-level-meter", { level: 40, unavailable: true });
    await inner(el)?.updateComplete;
    expect(shadowText(inner(el) as Element)).toBe("Level unavailable");
    expect(inner(el)?.shadowRoot?.querySelector<HTMLElement>(".fill")?.style.width).toBe("0.00%");
  });
});

describe("bn-stat-tile", () => {
  it("formats values: plain, compact from 10,000, a dash for null", () => {
    expect(formatStat(162, hass.locale)).toBe("162");
    expect(formatStat(9999, hass.locale)).toBe("9,999");
    expect(formatStat(12_900, hass.locale)).toBe("12.9K");
    expect(formatStat(null, hass.locale)).toBe("–");
  });

  it("renders the value over its label, as a button when interactive", async () => {
    const el = await mount("bn-stat-tile", { value: 20478, label: "Detections all time" });
    expect(el.shadowRoot?.querySelector(".value span")?.textContent).toBe("20.5K");
    expect(el.shadowRoot?.querySelector(".label")?.textContent).toBe("Detections all time");
    expect(el.shadowRoot?.querySelector("button")).toBeNull();
    const pressable = await mount("bn-stat-tile", { value: 8, label: "Species today", interactive: true });
    expect(pressable.shadowRoot?.querySelector("button.tile")).not.toBeNull();
  });
});

describe("bn-segmented", () => {
  const options = [
    { value: "today", label: "Today" },
    { value: "week", label: "Week" },
    { value: "all", label: "All", ariaLabel: "All time" },
  ];

  it("is a radio group with one tab stop", async () => {
    const el = await mount("bn-segmented", { options, value: "week", label: "Period" });
    const group = el.shadowRoot?.querySelector("[role='radiogroup']");
    expect(group?.getAttribute("aria-label")).toBe("Period");
    const radios = [...(el.shadowRoot?.querySelectorAll("[role='radio']") ?? [])];
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(radios[2]?.getAttribute("aria-label")).toBe("All time");
  });

  it("fires value-changed on click and on arrow keys, wrapping", async () => {
    const el = await mount("bn-segmented", { options, value: "today" });
    const seen: string[] = [];
    el.addEventListener("value-changed", (ev) => seen.push((ev as CustomEvent<{ value: string }>).detail.value));
    el.shadowRoot?.querySelectorAll<HTMLElement>("[role='radio']")[1]?.click();
    expect(el.value).toBe("week");
    const group = el.shadowRoot?.querySelector("[role='radiogroup']");
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(seen).toEqual(["week", "all", "today"]);
    // Choosing the current value again says nothing.
    el.shadowRoot?.querySelectorAll<HTMLElement>("[role='radio']")[0]?.click();
    expect(seen).toHaveLength(3);
  });

  it("does nothing while disabled", async () => {
    const el = await mount("bn-segmented", { options, value: "today", disabled: true });
    const spy = vi.fn();
    el.addEventListener("value-changed", spy);
    el.shadowRoot
      ?.querySelector("[role='radiogroup']")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(spy).not.toHaveBeenCalled();
    expect(el.value).toBe("today");
  });
});

describe("bn-state", () => {
  it("empty: the drawing, a heading and a sentence", async () => {
    const el = await mount("bn-state", { heading: "No detections yet", message: "BirdNET-Go is listening." });
    expect(el.getAttribute("kind")).toBe("empty");
    expect(el.shadowRoot?.querySelector(".art svg")).not.toBeNull();
    expect(shadowText(el)).toBe("No detections yet BirdNET-Go is listening.");
    const compact = await mount("bn-state", { heading: "No detections in this period", compact: true });
    expect(compact.shadowRoot?.querySelector(".art")).toBeNull();
  });

  it("error is an alert, notice is a status", async () => {
    const error = await mount("bn-state", { kind: "error", heading: "Could not load this period." });
    expect(error.shadowRoot?.querySelector("[role='alert']")).not.toBeNull();
    expect(error.shadowRoot?.querySelector(".state > svg")).not.toBeNull();
    const notice = await mount("bn-state", { kind: "notice", heading: "Sources are hidden with guest access." });
    expect(notice.shadowRoot?.querySelector("[role='status']")).not.toBeNull();
  });
});

describe("bn-species-image", () => {
  const frame = (el: Element) => el.shadowRoot?.querySelector(".frame");
  const report = (el: Element, state: string) =>
    el.shadowRoot?.querySelector("img")?.dispatchEvent(new CustomEvent("bn-media-state", { detail: { state, path: null } }));

  it("shows the glyph until the signed photo has loaded", async () => {
    const el = await mount("bn-species-image", { hass, path: "/api/birdnet_go/e/media/species/Corvus", alt: "American Crow" });
    expect(frame(el)?.getAttribute("data-state")).toBe("loading");
    expect(el.shadowRoot?.querySelector(".glyph svg")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".glyph")?.getAttribute("aria-label")).toBe("American Crow");
    // The template never carries the unsigned path.
    expect(el.shadowRoot?.querySelector("img")?.getAttribute("src") ?? "").not.toContain("/api/birdnet_go/");
    report(el, "loaded");
    await el.updateComplete;
    expect(frame(el)?.getAttribute("data-state")).toBe("loaded");
    expect(el.shadowRoot?.querySelector(".glyph")?.hasAttribute("aria-label")).toBe(false);
  });

  it("keeps the glyph when the photo is missing or failed", async () => {
    const el = await mount("bn-species-image", { hass, path: "/api/birdnet_go/e/media/species/Nope" });
    report(el, "missing");
    await el.updateComplete;
    expect(frame(el)?.getAttribute("data-state")).toBe("missing");
  });

  it("renders no image element when images are off", async () => {
    const el = await mount("bn-species-image", { hass, path: null });
    expect(frame(el)?.getAttribute("data-state")).toBe("off");
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
  });
});
