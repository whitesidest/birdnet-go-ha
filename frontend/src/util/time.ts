/**
 * Dates and times that follow the user's Home Assistant profile: 12- or
 * 24-hour clock (`hass.locale.time_format`), and the browser's or the
 * server's time zone (`hass.locale.time_zone`). Relative times use
 * `Intl.RelativeTimeFormat`; `RelativeTimeController` re-renders a host
 * every 30 s so they stay current (§15.6).
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { HomeAssistant } from "../types/ha";

type TimeHass = Pick<HomeAssistant, "locale" | "config"> | undefined;

/** The IANA zone to format in, or `undefined` for the browser's own. */
export function timeZoneFor(hass: TimeHass): string | undefined {
  if (hass?.locale?.time_zone === "server" && hass.config?.time_zone) {
    return hass.config.time_zone;
  }
  return undefined;
}

/** Whether to use a 12-hour clock, or `undefined` to let the locale decide. */
export function hour12For(hass: TimeHass): boolean | undefined {
  switch (hass?.locale?.time_format) {
    case "12":
      return true;
    case "24":
      return false;
    case "system": {
      const resolved = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
      return resolved.hour12;
    }
    default:
      return undefined;
  }
}

function language(hass: TimeHass): string | undefined {
  return hass?.locale?.language;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dateTimeFormat(hass: TimeHass, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const opts: Intl.DateTimeFormatOptions = { ...options };
  const tz = timeZoneFor(hass);
  if (tz) opts.timeZone = tz;
  if (opts.hour !== undefined) {
    const h12 = hour12For(hass);
    if (h12 !== undefined) opts.hour12 = h12;
  }
  const lang = language(hass);
  const key = JSON.stringify([lang, opts]);
  let fmt = dtfCache.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(lang, opts);
    } catch {
      fmt = new Intl.DateTimeFormat(undefined, opts);
    }
    dtfCache.set(key, fmt);
  }
  return fmt;
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `9:42 AM` or `09:42`. */
export function formatTime(value: string | number | Date | null | undefined, hass: TimeHass): string {
  const date = toDate(value);
  return date ? dateTimeFormat(hass, { hour: "numeric", minute: "2-digit" }).format(date) : "–";
}

/** `Dec 26, 2026`. */
export function formatDate(value: string | number | Date | null | undefined, hass: TimeHass): string {
  const date = toDate(value);
  return date
    ? dateTimeFormat(hass, { year: "numeric", month: "short", day: "numeric" }).format(date)
    : "–";
}

/** `Dec 26, 2026, 9:42 AM`. */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  hass: TimeHass,
): string {
  const date = toDate(value);
  return date
    ? dateTimeFormat(hass, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }).format(date)
    : "–";
}

/**
 * A calendar date of the contract (`YYYY-MM-DD`, server time zone) as a
 * short label: `Dec 26`, or `Fri` with `weekday: true`. Formatted in UTC so
 * the date never shifts across zones.
 */
export function formatIsoDate(
  isoDate: string,
  hass: TimeHass,
  style: "short" | "weekday" | "long" = "short",
): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  const options: Intl.DateTimeFormatOptions =
    style === "weekday"
      ? { weekday: "short", timeZone: "UTC" }
      : style === "long"
        ? { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }
        : { month: "short", day: "numeric", timeZone: "UTC" };
  try {
    return new Intl.DateTimeFormat(language(hass), options).format(date);
  } catch {
    return isoDate;
  }
}

/**
 * Minutes after local midnight (as in `SunTimes`) as a clock time:
 * `420` → `7:00 AM` / `07:00`. Wall-clock, so no time zone is applied.
 */
export function formatMinutes(minutes: number, hass: TimeHass): string {
  const date = new Date(Date.UTC(2000, 0, 1, Math.floor(minutes / 60), Math.round(minutes % 60)));
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", timeZone: "UTC" };
  const h12 = hour12For(hass);
  if (h12 !== undefined) opts.hour12 = h12;
  try {
    return new Intl.DateTimeFormat(language(hass), opts).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, opts).format(date);
  }
}

/** An hour of the day as an axis label: `6 AM` / `06`. */
export function formatHour(hour: number, hass: TimeHass): string {
  const date = new Date(Date.UTC(2000, 0, 1, hour, 0));
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", timeZone: "UTC" };
  const h12 = hour12For(hass);
  if (h12 !== undefined) opts.hour12 = h12;
  try {
    return new Intl.DateTimeFormat(language(hass), opts).format(date);
  } catch {
    return String(hour);
  }
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/** `2 minutes ago`, `in 3 hours`, `now`. */
export function formatRelative(
  value: string | number | Date | null | undefined,
  hass: TimeHass,
  now: number = Date.now(),
): string {
  const date = toDate(value);
  if (!date) return "–";
  const seconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  let rtf: Intl.RelativeTimeFormat;
  try {
    rtf = new Intl.RelativeTimeFormat(language(hass), { numeric: "auto" });
  } catch {
    rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  }
  if (abs < 45) return rtf.format(0, "second");
  for (const [unit, size] of UNITS) {
    if (abs >= size || unit === "second") {
      return rtf.format(Math.round(seconds / size), unit);
    }
  }
  return rtf.format(0, "second");
}

/** A duration from `start` until now: `9d 7h`, `3h 12m`, `5m`. */
export function formatUptime(start: string | null | undefined, now: number = Date.now()): string {
  const date = toDate(start);
  if (!date) return "–";
  let minutes = Math.max(0, Math.floor((now - date.getTime()) / 60_000));
  const days = Math.floor(minutes / 1440);
  minutes -= days * 1440;
  const hours = Math.floor(minutes / 60);
  minutes -= hours * 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** Interval at which relative times refresh. */
export const RELATIVE_REFRESH_MS = 30_000;

/** Re-renders its host every 30 s while connected, for relative times. */
export class RelativeTimeController implements ReactiveController {
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly intervalMs = RELATIVE_REFRESH_MS,
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    this.timer = setInterval(() => this.host.requestUpdate(), this.intervalMs);
  }

  hostDisconnected(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
}
