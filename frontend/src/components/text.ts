/**
 * Small text helpers shared by the components: plural counts, hour ranges
 * for tooltips ("7 to 8 AM") and clip times ("0:04").
 */
import { localize } from "../localize/localize";
import type { HomeAssistant } from "../types/ha";
import { formatCount } from "../util/format";
import { formatHour, formatMinutes } from "../util/time";

type TextHass = Pick<HomeAssistant, "locale" | "language" | "config"> | undefined;

/** "1 detection", "22 detections", with the number in the user's format. */
export function detectionCount(count: number, hass: TextHass): string {
  const key = count === 1 ? "component.count.detections_one" : "component.count.detections_other";
  return localize(hass, key, { count: formatCount(count, hass?.locale) });
}

/**
 * The hour starting at `hour` as a range: "7 to 8 AM", "11 AM to 12 PM",
 * or "07:00 to 08:00" on a 24-hour clock.
 */
export function formatHourRange(hour: number, hass: TextHass): string {
  const start = formatHour(hour, hass as HomeAssistant | undefined);
  const end = formatHour((hour + 1) % 24, hass as HomeAssistant | undefined);
  const range = (a: string, b: string) => localize(hass, "component.ribbon.range", { start: a, end: b });
  if (/^\d+$/.test(start.trim())) {
    return range(
      formatMinutes(hour * 60, hass as HomeAssistant | undefined),
      formatMinutes(((hour + 1) % 24) * 60, hass as HomeAssistant | undefined),
    );
  }
  const a = /^(\d+)(\D+)$/.exec(start);
  const b = /^(\d+)(\D+)$/.exec(end);
  if (a && b && a[2] === b[2]) return range(a[1] ?? start, end);
  return range(start, end);
}

/** Seconds as a clip time: `4` → "0:04", `91` → "1:31". */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}
