import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./bn-day-ribbon";
import { mount, testHass, unmountAll } from "./test-util";
import type { HomeAssistant } from "../types/ha";

let hass: HomeAssistant;
beforeEach(() => {
  hass = testHass();
});
afterEach(unmountAll);

const counts = Array.from({ length: 24 }, (_, i) => ({ 6: 11, 7: 22, 8: 5, 9: 10 })[i] ?? 0);
const steps = (el: Element) =>
  [...(el.shadowRoot?.querySelectorAll(".cell") ?? [])].map((c) => Number(c.getAttribute("data-step")));

describe("bn-day-ribbon", () => {
  it("draws 24 cells quantised on its own maximum", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts });
    const s = steps(el);
    expect(s).toHaveLength(24);
    expect(s[0]).toBe(0);
    expect(s[6]).toBe(2);
    expect(s[7]).toBe(4);
    expect(s[8]).toBe(1);
    expect(s[9]).toBe(2);
  });

  it("quantises on a shared maximum when given one", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts, max: 88 });
    expect(steps(el)[7]).toBe(1);
  });

  it("is one image with a spoken summary when static", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts, name: "American Crow" });
    const cells = el.shadowRoot?.querySelector(".cells");
    expect(cells?.getAttribute("role")).toBe("img");
    expect(cells?.getAttribute("aria-label")).toBe(
      "American Crow: 48 detections by hour. Busiest hour 7 to 8 AM with 22.",
    );
    expect(el.shadowRoot?.querySelector("[tabindex]")).toBeNull();
    expect(el.shadowRoot?.querySelector("table")).toBeNull();
  });

  it("says so when there is nothing, including for null counts", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts: null });
    expect(steps(el).every((s) => s === 0)).toBe(true);
    expect(el.shadowRoot?.querySelector(".cells")?.getAttribute("aria-label")).toBe("No detections by hour.");
  });

  it("interactive: one tab stop, arrow keys, labelled cells and a hidden table", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts, interactive: true, name: "American Crow" });
    const cells = () => [...(el.shadowRoot?.querySelectorAll<HTMLElement>(".cell") ?? [])];
    expect(cells().filter((c) => c.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(cells()[7]?.getAttribute("aria-label")).toBe("American Crow, 7 to 8 AM: 22 detections");
    expect(cells()[6]?.getAttribute("aria-label")).toBe("American Crow, 6 to 7 AM: 11 detections");

    const group = el.shadowRoot?.querySelector(".cells");
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await el.updateComplete;
    expect(cells().findIndex((c) => c.getAttribute("tabindex") === "0")).toBe(2);
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await el.updateComplete;
    expect(cells().findIndex((c) => c.getAttribute("tabindex") === "0")).toBe(23);
    group?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await el.updateComplete;
    expect(cells().findIndex((c) => c.getAttribute("tabindex") === "0")).toBe(23);

    const rows = el.shadowRoot?.querySelectorAll("table tbody tr");
    expect(rows).toHaveLength(24);
    expect(rows?.[7]?.textContent?.replace(/\s+/g, " ").trim()).toBe("7 to 8 AM 22");
  });

  it("opens the tooltip on the focused cell", async () => {
    const el = await mount("bn-day-ribbon", { hass, counts, interactive: true });
    const cell = el.shadowRoot?.querySelectorAll<HTMLElement>(".cell")[7];
    cell?.dispatchEvent(new FocusEvent("focus"));
    await el.updateComplete;
    const tooltip = el.shadowRoot?.querySelector("bn-tooltip");
    expect(tooltip?.open).toBe(true);
    expect(tooltip?.text).toBe("7 to 8 AM: 22 detections");
  });

  it("marks sunrise and sunset and labels the hours on request", async () => {
    const el = await mount("bn-day-ribbon", {
      hass,
      counts,
      hourLabels: true,
      sun: { date: "2026-12-26", civil_dawn: 390, sunrise: 420, sunset: 1080, civil_dusk: 1110 },
    });
    const suns = [...(el.shadowRoot?.querySelectorAll<HTMLElement>(".sun") ?? [])];
    expect(suns.map((s) => s.style.left)).toEqual(["29.17%", "75.00%"]);
    const labels = [...(el.shadowRoot?.querySelectorAll(".axis span") ?? [])].map((s) => s.textContent?.trim());
    expect(labels).toEqual(["12 AM", "6 AM", "12 PM", "6 PM"]);
  });
});
