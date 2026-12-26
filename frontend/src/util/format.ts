/**
 * Number formatting that follows the user's Home Assistant profile
 * (`hass.locale.number_format`), as Home Assistant's own frontend does.
 */
import type { FrontendLocaleData } from "../types/ha";

type LocaleLike = Pick<FrontendLocaleData, "language" | "number_format"> | undefined;

/** The `Intl` locale(s) for numbers, or `undefined` for the browser default. */
export function numberLocale(locale: LocaleLike): string | string[] | undefined {
  switch (locale?.number_format) {
    case "comma_decimal":
      return ["en-US", "en"];
    case "decimal_comma":
      return ["de", "es", "it"];
    case "space_comma":
      return ["fr", "sv", "cs"];
    case "system":
      return undefined;
    default:
      return locale?.language;
  }
}

const formatters = new Map<string, Intl.NumberFormat>();

function numberFormatter(locale: LocaleLike, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const opts: Intl.NumberFormatOptions = { ...options };
  if (locale?.number_format === "none") opts.useGrouping = false;
  const loc = numberLocale(locale);
  const key = JSON.stringify([loc, opts]);
  let formatter = formatters.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(loc, opts);
    } catch {
      formatter = new Intl.NumberFormat(undefined, opts);
    }
    formatters.set(key, formatter);
  }
  return formatter;
}

/** A plain number: `1,542` (or `1.542`, `1 542`, per profile). Null gives "–". */
export function formatNumber(
  value: number | null | undefined,
  locale: LocaleLike,
  options: Intl.NumberFormatOptions = {},
): string {
  if (value == null || !Number.isFinite(value)) return "–";
  return numberFormatter(locale, { maximumFractionDigits: 1, ...options }).format(value);
}

/** A whole count: `162`, `20,478`. */
export function formatCount(value: number | null | undefined, locale: LocaleLike): string {
  return formatNumber(value, locale, { maximumFractionDigits: 0 });
}

/** A 0–100 value as a percentage: `36%`, `12.4%` with `digits: 1`. */
export function formatPercent(
  value: number | null | undefined,
  locale: LocaleLike,
  digits = 0,
): string {
  if (value == null || !Number.isFinite(value)) return "–";
  return numberFormatter(locale, {
    style: "percent",
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  }).format(value / 100);
}

/** A 0–1 confidence as a percentage: `0.84` → `84%`. */
export function formatConfidence(value: number | null | undefined, locale: LocaleLike): string {
  return value == null ? "–" : formatPercent(value * 100, locale, 0);
}

/** Gigabytes with one decimal: `9.2 GB`. */
export function formatGigabytes(value: number | null | undefined, locale: LocaleLike): string {
  if (value == null || !Number.isFinite(value)) return "–";
  return `${formatNumber(value, locale, { maximumFractionDigits: 1 })} GB`;
}
