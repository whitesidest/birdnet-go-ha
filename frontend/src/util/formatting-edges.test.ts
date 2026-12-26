/** Edge inputs of the formatters: missing values and odd locales. */
import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { formatConfidence, formatGigabytes, formatNumber, formatPercent, numberLocale } from "./format";
import { formatDate, formatHour, formatIsoDate, formatMinutes, formatRelative, hour12For } from "./time";

const hass = (language: string, extra: Record<string, unknown> = {}) =>
  ({ locale: { language, time_format: "language", ...extra }, config: {} }) as unknown as HomeAssistant;

describe("missing values", () => {
  it("show a dash", () => {
    for (const value of [null, undefined, Number.NaN]) {
      expect(formatNumber(value, undefined)).toBe("–");
      expect(formatPercent(value, undefined)).toBe("–");
      expect(formatGigabytes(value, undefined)).toBe("–");
    }
    expect(formatConfidence(null, undefined)).toBe("–");
    expect(formatDate("not a date", undefined)).toBe("–");
    expect(formatRelative(null, undefined)).toBe("–");
    expect(formatIsoDate("garbage", undefined)).toBe("garbage");
  });
});

describe("locales", () => {
  it("follows the number format, or falls back for a bad language tag", () => {
    expect(numberLocale({ language: "de", number_format: "system" } as never)).toBeUndefined();
    expect(formatNumber(1234, { language: "not a tag!", number_format: "language" } as never)).toContain("234");
    const bad = hass("not a tag!");
    expect(formatDate("2026-12-26T10:00:00Z", bad)).not.toBe("–");
    expect(formatMinutes(420, bad)).toMatch(/7/);
    expect(formatHour(6, bad)).toMatch(/6/);
    expect(formatIsoDate("2026-12-26", bad)).toBe("2026-12-26");
    expect(formatRelative(Date.now() - 3600_000, bad)).toBeTruthy();
  });

  it("reads the system clock style", () => {
    expect(typeof hour12For(hass("en", { time_format: "system" }))).toBe("boolean");
  });
});
