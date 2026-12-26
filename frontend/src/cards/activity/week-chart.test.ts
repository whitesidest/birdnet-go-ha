import { afterEach, describe, expect, it } from "vitest";
import "./week-chart";
import { mount, shadowText, testHass, tick, unmountAll } from "../../components/test-util";
import type { BirdnetGoActivityWeekChart, DaySelectDetail } from "./week-chart";
import type { RangeModel } from "./transforms";

const dates = ["12", "13", "14", "15", "16", "17", "18"].map((d) => `2026-12-${d}`);

function range(counts: number[]): RangeModel {
  return {
    days: counts.map((count, i) => ({ date: dates[i] as string, count })),
  } as RangeModel;
}

async function chart(counts = [5, 9, 0, 3, 7, 2, 4]) {
  const el = await mount("birdnet-go-activity-week-chart", {
    hass: testHass(),
    range: range(counts),
    today: dates[6] as string,
    emptyHeading: "Nothing yet",
  });
  const col = (i: number) => el.shadowRoot?.querySelector<HTMLElement>(`.col[data-i="${i}"]`) as HTMLElement;
  return { el, col };
}

const key = async (el: BirdnetGoActivityWeekChart, from: HTMLElement, name: string) => {
  from.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  await el.updateComplete;
  await tick();
};

const tabStop = (el: BirdnetGoActivityWeekChart) =>
  el.shadowRoot?.querySelector<HTMLElement>(".col[tabindex='0']")?.dataset.i;

afterEach(unmountAll);

describe("activity week chart", () => {
  it("draws a column per day, a text table and a summary", async () => {
    const { el } = await chart();
    expect(el.shadowRoot?.querySelectorAll(".col")).toHaveLength(7);
    expect(el.shadowRoot?.querySelectorAll("tbody tr")).toHaveLength(7);
    expect(el.summary()).toContain("9");
    expect(tabStop(el)).toBe("6");
    expect(shadowText(el)).toContain("Today");
  });

  it("moves the single tab stop with the arrow keys", async () => {
    const { el, col } = await chart();
    await key(el, col(6), "ArrowLeft");
    expect(tabStop(el)).toBe("5");
    await key(el, col(5), "Home");
    expect(tabStop(el)).toBe("0");
    await key(el, col(0), "ArrowLeft");
    expect(tabStop(el)).toBe("0");
    await key(el, col(0), "ArrowRight");
    expect(tabStop(el)).toBe("1");
    await key(el, col(1), "End");
    expect(tabStop(el)).toBe("6");
    await key(el, col(6), "Escape");
    await key(el, col(6), "a");
    expect(tabStop(el)).toBe("6");
  });

  it("opens a day on Enter, Space or a press", async () => {
    const { el, col } = await chart();
    const picked: string[] = [];
    el.addEventListener("day-select", (ev) => picked.push((ev as CustomEvent<DaySelectDetail>).detail.date));
    col(1).click();
    await key(el, col(6), "Enter");
    await key(el, col(6), " ");
    expect(picked).toEqual([dates[1], dates[6], dates[6]]);
  });

  it("shows a tooltip on hover and focus and hides it on leave", async () => {
    const { el, col } = await chart();
    col(2).dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    col(2).dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    col(3).dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
    col(4).dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await el.updateComplete;
    el.shadowRoot?.querySelector(".cols")?.dispatchEvent(new PointerEvent("pointerleave"));
    col(4).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await el.updateComplete;
    expect(tabStop(el)).toBe("4");
  });

  it("says so when there were no detections", async () => {
    const { el } = await chart([0, 0, 0, 0, 0, 0, 0]);
    expect(el.shadowRoot?.querySelector("bn-state")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".bar")).toBeNull();
  });

  it("renders nothing without data", async () => {
    const el = await mount("birdnet-go-activity-week-chart", { hass: testHass() });
    expect(el.shadowRoot?.querySelector(".plot")).toBeNull();
    expect(el.summary()).toBe("");
  });
});
