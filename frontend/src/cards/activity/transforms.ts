/**
 * Pure data transforms of the activity card (architecture.md §18.4): the
 * day and range models, the shared heat quantisation and its legend ranges,
 * sun geometry, date stepping and label thinning. No DOM, no Lit.
 */
import { HEAT_STEPS, heatStep } from "../../styles/tokens";
import type {
  ActivityDayResponse,
  DailyCount,
  ISODate,
  Snapshot,
  SpeciesStats,
  SunTimes,
} from "../../types/contract";

export const HOURS = 24;
const MINUTES_PER_DAY = 1440;

/** Everything the day view draws, whatever it came from. */
export interface DayModel {
  date: ISODate;
  total: number;
  /** 24 numbers. */
  hourly: number[];
  /** Most detections first. */
  species: SpeciesStats[];
  sun: SunTimes | null;
}

/** Everything the week view draws. */
export interface RangeModel {
  /** Oldest first, ending today. */
  days: DailyCount[];
  total: number;
}

/** 24 non-negative numbers, whatever came in. */
export function normaliseHours(values: readonly number[] | null | undefined): number[] {
  return Array.from({ length: HOURS }, (_, i) => {
    const n = values?.[i];
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
  });
}

/** Today's day model from the live snapshot (§18.4: today comes from `S`). */
export function dayFromSnapshot(snapshot: Snapshot): DayModel {
  return {
    date: snapshot.summary.date,
    total: snapshot.summary.detections_today,
    hourly: normaliseHours(snapshot.activity.hourly_today),
    species: sortSpecies(snapshot.species_today),
    sun: snapshot.activity.sun,
  };
}

/** Another date's model from `birdnet_go/activity/day`. */
export function dayFromResponse(response: ActivityDayResponse): DayModel {
  return {
    date: response.date,
    total: response.total,
    hourly: normaliseHours(response.hourly_totals),
    species: sortSpecies(response.species),
    sun: response.sun,
  };
}

/** Most detections first; ties by common name, so the order is stable. */
export function sortSpecies(species: readonly SpeciesStats[]): SpeciesStats[] {
  return [...species].sort(
    (a, b) => b.count - a.count || a.species.common_name.localeCompare(b.species.common_name),
  );
}

export function rangeFromDays(days: readonly DailyCount[]): RangeModel {
  const clean = days.map((d) => ({ date: d.date, count: d.count > 0 ? d.count : 0 }));
  return { days: clean, total: clean.reduce((sum, d) => sum + d.count, 0) };
}

/** A day with nothing heard. */
export function isDayEmpty(day: DayModel): boolean {
  return day.total <= 0 && day.hourly.every((n) => n === 0) && day.species.every((s) => s.count <= 0);
}

export function isRangeEmpty(range: RangeModel): boolean {
  return range.days.every((d) => d.count <= 0);
}

/**
 * The top of the heat scale: the largest hourly count of any species that
 * day. Taken over every species, not only the rows shown, so "Show more"
 * never repaints the rows already on screen.
 */
export function gridMax(species: readonly SpeciesStats[]): number {
  let max = 0;
  for (const row of species) {
    for (const n of row.hourly_counts ?? []) if (n > max) max = n;
  }
  return max;
}

/** Heat step 0 to 4 of one cell: four equal-width bins of `1..max` (§18.4). */
export const cellStep = heatStep;

/** One legend swatch: the counts that take this step, or `null` if none can. */
export interface HeatRange {
  step: number;
  min: number;
  max: number;
}

/**
 * The integer counts that fall into each heat step for a grid maximum, as
 * `heatStep` assigns them. Step 0 is always exactly 0. A step that no whole
 * number reaches (small maxima) is `null`.
 */
export function heatRanges(max: number): (HeatRange | null)[] {
  const ranges: (HeatRange | null)[] = [{ step: 0, min: 0, max: 0 }];
  const top = Math.max(0, Math.floor(max));
  for (let step = 1; step <= HEAT_STEPS; step++) {
    // heatStep(v) = ceil(v / max * 4): v is in ((step-1)/4 * max, step/4 * max].
    const lo = Math.floor(((step - 1) * top) / HEAT_STEPS) + 1;
    const hi = Math.floor((step * top) / HEAT_STEPS);
    ranges.push(top > 0 && lo <= hi ? { step, min: lo, max: hi } : null);
  }
  return ranges;
}

/** Index of the largest value (the first on a tie), or -1 when all are 0. */
export function peakIndex(values: readonly number[]): number {
  let best = -1;
  let bestValue = 0;
  values.forEach((v, i) => {
    if (v > bestValue) {
      best = i;
      bestValue = v;
    }
  });
  return best;
}

/** Sun geometry as fractions of the day (0 to 1), for absolute positioning. */
export interface SunLayout {
  sunrise: number;
  sunset: number;
  /** End of the night tint at the left: civil dawn. */
  dawn: number;
  /** Start of the night tint at the right: civil dusk. */
  dusk: number;
}

const fraction = (minutes: number) => Math.min(1, Math.max(0, minutes / MINUTES_PER_DAY));

/**
 * Where the sunrise and sunset hairlines and the night tint go. `null` when
 * there are no sun times or they make no sense (polar day or night).
 */
export function sunLayout(sun: SunTimes | null | undefined): SunLayout | null {
  if (!sun) return null;
  const { sunrise, sunset } = sun;
  if (![sunrise, sunset].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  if (sunset <= sunrise) return null;
  const dawn = Number.isFinite(sun.civil_dawn) && sun.civil_dawn <= sunrise ? sun.civil_dawn : sunrise;
  const dusk = Number.isFinite(sun.civil_dusk) && sun.civil_dusk >= sunset ? sun.civil_dusk : sunset;
  return { sunrise: fraction(sunrise), sunset: fraction(sunset), dawn: fraction(dawn), dusk: fraction(dusk) };
}

// ---- Dates ------------------------------------------------------------------

/** `YYYY-MM-DD` plus `days` (negative to go back). Calendar arithmetic in UTC. */
export function addDays(date: ISODate, days: number): ISODate {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: ISODate, b: ISODate): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 0;
}

export type RelativeDay = "today" | "yesterday" | "other";

export function relativeDay(date: ISODate, today: ISODate): RelativeDay {
  const diff = daysBetween(date, today);
  return diff === 0 ? "today" : diff === 1 ? "yesterday" : "other";
}

/**
 * Which day labels a range shows at each width class. Counted back from
 * today, so today's label is always shown and the others keep an even beat.
 * `wide` and `medium` are the stride at those widths; narrow uses `narrow`.
 */
export interface LabelStride {
  wide: number;
  medium: number;
  narrow: number;
}

export function labelStride(dayCount: number): LabelStride {
  if (dayCount <= 7) return { wide: 1, medium: 1, narrow: 1 };
  if (dayCount <= 14) return { wide: 1, medium: 2, narrow: 2 };
  return { wide: 2, medium: 5, narrow: 5 };
}

/**
 * The columns that carry a value label in the week view: the highest and
 * today (the last column). When the two are close enough to collide, only
 * the highest keeps its label.
 */
export function labelledColumns(counts: readonly number[]): number[] {
  const peak = peakIndex(counts);
  const today = counts.length - 1;
  if (peak < 0) return [];
  if (peak === today) return [peak];
  const minGap = counts.length > 7 ? 3 : 2;
  const out = [peak];
  if (today - peak >= minGap && (counts[today] ?? 0) > 0) out.push(today);
  return out;
}

/** The rows to show: the first `rows`, plus however many "Show more" added. */
export function visibleRows<T>(species: readonly T[], rows: number, extra: number): T[] {
  if (rows <= 0) return [];
  return species.slice(0, rows + Math.max(0, extra));
}

/** How many rows one press of "Show more" adds. */
export function showMoreStep(rows: number): number {
  return Math.max(rows, 10);
}
