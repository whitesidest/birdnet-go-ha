import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { formatHour, formatIsoDate, formatMinutes, formatRelative, formatTime, formatUptime, timeZoneFor } from "./time";

type H = Pick<HomeAssistant, "locale" | "config">;
const hass = (time_format: "12" | "24" | "language", time_zone: "local" | "server" = "server", language = "en"): H => ({
  locale: { language, number_format: "language", time_format, time_zone },
  config: { time_zone: "America/Los_Angeles" },
});

describe("time", () => {
  const at = "2026-12-26T09:42:58-08:00";

  it("uses the server time zone when asked", () => {
    expect(timeZoneFor(hass("24", "server"))).toBe("America/Los_Angeles");
    expect(timeZoneFor(hass("24", "local"))).toBeUndefined();
  });

  it("follows the 12/24-hour setting", () => {
    expect(formatTime(at, hass("24"))).toBe("09:42");
    expect(formatTime(at, hass("12")).replace(/\s/g, " ")).toBe("9:42 AM");
  });

  it("formats wall-clock minutes and hours without zone shifts", () => {
    expect(formatMinutes(420, hass("24", "local"))).toBe("07:00");
    expect(formatMinutes(1080, hass("12", "local")).replace(/\s/g, " ")).toBe("6:00 PM");
    expect(formatHour(6, hass("24"))).toBe("06");
  });

  it("formats contract dates without shifting the day", () => {
    expect(formatIsoDate("2026-12-26", hass("24"))).toBe("Dec 26");
    expect(formatIsoDate("2026-12-26", hass("24"), "weekday")).toBe("Sat");
  });

  it("formats relative times", () => {
    const now = Date.parse(at);
    expect(formatRelative(at, hass("24"), now + 10_000)).toBe("now");
    expect(formatRelative(at, hass("24"), now + 120_000)).toBe("2 minutes ago");
    expect(formatRelative(at, hass("24"), now + 3 * 3600_000)).toBe("3 hours ago");
    expect(formatRelative(at, hass("24"), now + 86400_000)).toBe("yesterday");
    expect(formatRelative(null, hass("24"))).toBe("–");
  });

  it("formats uptime", () => {
    const now = Date.parse(at);
    expect(formatUptime("2026-12-16T02:15:27-08:00", now)).toBe("10d 7h");
    expect(formatUptime(at, now + 65 * 60_000)).toBe("1h 5m");
  });
});
