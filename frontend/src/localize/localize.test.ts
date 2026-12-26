import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { localize } from "./localize";

const hass = (language: string) =>
  ({ locale: { language }, language }) as unknown as Pick<HomeAssistant, "locale" | "language">;

describe("localize", () => {
  it("looks up nested keys and fills placeholders", () => {
    expect(localize(hass("en"), "state.offline")).toBe("BirdNET-Go is offline");
    expect(localize(hass("en"), "state.last_update", { time: "12 minutes ago" })).toBe(
      "Last update 12 minutes ago",
    );
  });

  it("falls back to English, then to the key", () => {
    expect(localize(hass("pt-BR"), "state.offline")).toBe("BirdNET-Go is offline");
    expect(localize(hass("en"), "no.such.key")).toBe("no.such.key");
    expect(localize(undefined, "error.action_retry")).toBe("Try again");
  });
});
