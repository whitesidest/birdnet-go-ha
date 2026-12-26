import { describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { cachedCommand, callCommand, clearCommandCache, entryIdOfPath, toWsError } from "./commands";

function hassWith(callWS: (msg: unknown) => Promise<unknown>): HomeAssistant {
  return { connection: {}, callWS } as unknown as HomeAssistant;
}

describe("commands", () => {
  it("normalises errors", () => {
    expect(toWsError({ code: "not_found", message: "m" })).toEqual({ code: "not_found", message: "m" });
    expect(toWsError(3).code).toBe("connection_lost");
    expect(toWsError(new Error("boom"))).toEqual({ code: "unknown_error", message: "boom" });
  });

  it("callCommand rejects with a WsError", async () => {
    const hass = hassWith(() => Promise.reject({ code: "unknown_command", message: "Unknown command." }));
    await expect(callCommand(hass, { type: "birdnet_go/entries" })).rejects.toEqual({
      code: "unknown_command",
      message: "Unknown command.",
    });
  });

  it("caches identical requests regardless of key order, and not failures", async () => {
    const callWS = vi.fn((_msg: unknown) => Promise.resolve({ ok: true }));
    const hass = hassWith(callWS);
    await cachedCommand(hass, { type: "birdnet_go/species", period: "week", limit: 5 });
    await cachedCommand(hass, { type: "birdnet_go/species", limit: 5, period: "week" });
    expect(callWS).toHaveBeenCalledTimes(1);
    await cachedCommand(hass, { type: "birdnet_go/species", period: "all" });
    expect(callWS).toHaveBeenCalledTimes(2);
    clearCommandCache(hass, "birdnet_go/species");
    await cachedCommand(hass, { type: "birdnet_go/species", period: "all" });
    expect(callWS).toHaveBeenCalledTimes(3);

    const failing = vi.fn(() => Promise.reject({ code: "unavailable", message: "x" }));
    const hass2 = hassWith(failing);
    await expect(cachedCommand(hass2, { type: "birdnet_go/entries" })).rejects.toBeTruthy();
    await expect(cachedCommand(hass2, { type: "birdnet_go/entries" })).rejects.toBeTruthy();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("expires cached answers", async () => {
    vi.useFakeTimers();
    const callWS = vi.fn(() => Promise.resolve({}));
    const hass = hassWith(callWS);
    await cachedCommand(hass, { type: "birdnet_go/entries" }, 1000);
    vi.advanceTimersByTime(1001);
    await cachedCommand(hass, { type: "birdnet_go/entries" }, 1000);
    expect(callWS).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("extracts the entry id of a media path", () => {
    expect(entryIdOfPath("/api/birdnet_go/01JF/media/audio/1")).toBe("01JF");
    expect(entryIdOfPath("/local/x.png")).toBeNull();
  });
});
