import { describe, expect, it } from "vitest";
import { buildActivityDay, buildSnapshot } from "../../demo/fixtures";
import { heatStep } from "../../styles/tokens";
import type { SpeciesStats } from "../../types/contract";
import {
  addDays,
  dayFromResponse,
  dayFromSnapshot,
  daysBetween,
  gridMax,
  heatRanges,
  isDayEmpty,
  isRangeEmpty,
  labelStride,
  labelledColumns,
  normaliseHours,
  peakIndex,
  rangeFromDays,
  relativeDay,
  showMoreStep,
  sortSpecies,
  sunLayout,
  visibleRows,
} from "./transforms";

describe("activity transforms: heat scale", () => {
  it("legend ranges agree with the step every cell gets, for any maximum", () => {
    for (let max = 1; max <= 60; max++) {
      const ranges = heatRanges(max);
      expect(ranges[0]).toEqual({ step: 0, min: 0, max: 0 });
      for (let v = 0; v <= max; v++) {
        const step = heatStep(v, max);
        const range = ranges[step];
        expect(range, `max ${max}, value ${v}`).not.toBeNull();
        expect(v).toBeGreaterThanOrEqual(range?.min ?? Infinity);
        expect(v).toBeLessThanOrEqual(range?.max ?? -Infinity);
      }
      // The top step always ends at the maximum, and ranges never overlap.
      expect(ranges[4]?.max).toBe(max);
      const used = ranges.filter((r): r is NonNullable<typeof r> => r !== null);
      used.slice(1).forEach((r, i) => expect(r.min).toBe((used[i]?.max ?? 0) + 1));
    }
  });

  it("marks steps no whole number reaches at small maxima", () => {
    expect(heatRanges(2)).toEqual([
      { step: 0, min: 0, max: 0 },
      null,
      { step: 2, min: 1, max: 1 },
      null,
      { step: 4, min: 2, max: 2 },
    ]);
    expect(heatRanges(0).slice(1)).toEqual([null, null, null, null]);
    expect(heatRanges(22).slice(1)).toEqual([
      { step: 1, min: 1, max: 5 },
      { step: 2, min: 6, max: 11 },
      { step: 3, min: 12, max: 16 },
      { step: 4, min: 17, max: 22 },
    ]);
  });

  it("takes the grid maximum over every species, not only the rows shown", () => {
    const day = buildActivityDay("2026-12-25");
    expect(gridMax(day.species)).toBe(22); // American Crow, 7 AM
    const hidden = { ...(day.species[0] as SpeciesStats), hourly_counts: normaliseHours([0, 40]) } as SpeciesStats;
    expect(gridMax([...day.species, hidden])).toBe(40);
    expect(gridMax([])).toBe(0);
  });
});

describe("activity transforms: day and range models", () => {
  it("builds today from the snapshot and other dates from the command", () => {
    const snapshot = buildSnapshot({ now: new Date("2026-12-26T12:00:00") });
    const today = dayFromSnapshot(snapshot);
    expect(today.date).toBe(snapshot.summary.date);
    expect(today.total).toBe(snapshot.summary.detections_today);
    expect(today.hourly).toEqual(snapshot.activity.hourly_today);
    expect(today.sun).toBe(snapshot.activity.sun);
    expect(today.species.map((s) => s.count)).toEqual([...today.species.map((s) => s.count)].sort((a, b) => b - a));

    const other = dayFromResponse(buildActivityDay("2026-12-20"));
    expect(other.date).toBe("2026-12-20");
    expect(other.hourly).toHaveLength(24);
    expect(isDayEmpty(other)).toBe(false);
  });

  it("normalises hours and sorts species stably", () => {
    expect(normaliseHours([1, -2, Number.NaN, 3])).toEqual([1, 0, 0, 3, ...Array(20).fill(0)]);
    expect(normaliseHours(null)).toHaveLength(24);
    const make = (name: string, count: number) => ({ species: { common_name: name }, count }) as SpeciesStats;
    expect(sortSpecies([make("B", 2), make("C", 5), make("A", 2)]).map((s) => s.species.common_name)).toEqual([
      "C",
      "A",
      "B",
    ]);
  });

  it("knows an empty day and an empty range", () => {
    const empty = dayFromSnapshot(buildSnapshot({ empty: true }));
    expect(isDayEmpty(empty)).toBe(true);
    const range = rangeFromDays([
      { date: "2026-12-25", count: 0 },
      { date: "2026-12-26", count: -1 },
    ]);
    expect(range.total).toBe(0);
    expect(isRangeEmpty(range)).toBe(true);
    expect(rangeFromDays([{ date: "2026-12-26", count: 4 }]).total).toBe(4);
  });

  it("finds the peak, or none", () => {
    expect(peakIndex([0, 3, 7, 7, 1])).toBe(2);
    expect(peakIndex([0, 0])).toBe(-1);
  });
});

describe("activity transforms: sun", () => {
  it("places sunrise, sunset and the civil twilight tint as fractions of the day", () => {
    expect(sunLayout({ date: "2026-12-26", civil_dawn: 390, sunrise: 420, sunset: 1080, civil_dusk: 1110 })).toEqual({
      dawn: 390 / 1440,
      sunrise: 420 / 1440,
      sunset: 1080 / 1440,
      dusk: 1110 / 1440,
    });
  });

  it("drops sun times that make no sense and clamps the rest", () => {
    expect(sunLayout(null)).toBeNull();
    expect(sunLayout({ date: "x", civil_dawn: 0, sunrise: 600, sunset: 600, civil_dusk: 0 })).toBeNull();
    const odd = sunLayout({ date: "x", civil_dawn: 500, sunrise: 300, sunset: 1500, civil_dusk: 1400 });
    expect(odd).toEqual({ dawn: 300 / 1440, sunrise: 300 / 1440, sunset: 1, dusk: 1 });
  });
});

describe("activity transforms: dates and labels", () => {
  it("steps calendar dates across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(daysBetween("2026-12-20", "2026-12-26")).toBe(6);
    expect(addDays("nonsense", 1)).toBe("nonsense");
  });

  it("names today and yesterday", () => {
    expect(relativeDay("2026-12-26", "2026-12-26")).toBe("today");
    expect(relativeDay("2026-12-25", "2026-12-26")).toBe("yesterday");
    expect(relativeDay("2026-12-01", "2026-12-26")).toBe("other");
  });

  it("thins day labels by range length and width", () => {
    expect(labelStride(7)).toEqual({ wide: 1, medium: 1, narrow: 1 });
    expect(labelStride(14)).toEqual({ wide: 1, medium: 2, narrow: 2 });
    expect(labelStride(30)).toEqual({ wide: 2, medium: 5, narrow: 5 });
  });

  it("labels the highest column and today unless they would collide", () => {
    expect(labelledColumns([5, 9, 3, 2, 1, 0, 4])).toEqual([1, 6]);
    expect(labelledColumns([5, 2, 3, 2, 1, 9, 4])).toEqual([5]);
    expect(labelledColumns([1, 2, 3, 4, 5, 6, 7])).toEqual([6]);
    expect(labelledColumns([0, 0, 0])).toEqual([]);
    expect(labelledColumns([9, 1, 1, 1, 1, 1, 1, 1, 0])).toEqual([0]);
  });

  it("limits rows and grows them with Show more", () => {
    const list = Array.from({ length: 30 }, (_, i) => i);
    expect(visibleRows(list, 6, 0)).toHaveLength(6);
    expect(visibleRows(list, 6, showMoreStep(6))).toHaveLength(16);
    expect(visibleRows(list, 0, 10)).toEqual([]);
    expect(showMoreStep(20)).toBe(20);
  });
});
