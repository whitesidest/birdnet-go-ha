import { describe, expect, it } from "vitest";
import type { FrontendLocaleData } from "../types/ha";
import { formatConfidence, formatCount, formatGigabytes, formatNumber, formatPercent } from "./format";

const loc = (number_format: FrontendLocaleData["number_format"], language = "en"): FrontendLocaleData => ({
  language,
  number_format,
  time_format: "language",
  time_zone: "local",
});

describe("format", () => {
  it("follows the number format setting", () => {
    expect(formatCount(20478, loc("language"))).toBe("20,478");
    expect(formatCount(20478, loc("language", "de"))).toBe("20.478");
    expect(formatCount(20478, loc("comma_decimal", "de"))).toBe("20,478");
    expect(formatCount(20478, loc("decimal_comma"))).toBe("20.478");
    expect(formatCount(20478, loc("none"))).toBe("20478");
    expect(formatNumber(9.18, loc("decimal_comma"))).toBe("9,2");
  });

  it("formats percentages, confidence and sizes", () => {
    expect(formatPercent(36.1, loc("language"))).toBe("36%");
    expect(formatPercent(12.44, loc("language"), 1)).toBe("12.4%");
    expect(formatConfidence(0.84, loc("language"))).toBe("84%");
    expect(formatGigabytes(9.18, loc("language"))).toBe("9.2 GB");
  });

  it("shows a dash for missing values", () => {
    expect(formatCount(null, loc("language"))).toBe("–");
    expect(formatPercent(undefined, loc("language"))).toBe("–");
    expect(formatConfidence(null, loc("language"))).toBe("–");
  });
});
