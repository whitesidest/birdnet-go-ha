import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { NOT_SIGNED, isNotSigned, newAttempts, recoverMedia, signedUrl } from "./media";

const P1 = "/api/birdnet_go/e1/media/species/Corvus%20brachyrhynchos";
const P2 = "/api/birdnet_go/e1/media/spectrogram/1";
const P3 = "/api/birdnet_go/e2/media/audio/2";

function signingHass(expiresInMs = 24 * 3600_000) {
  let n = 0;
  const callWS = vi.fn((msg: { paths: string[] }) =>
    Promise.resolve({
      urls: Object.fromEntries(msg.paths.map((p) => [p, `${p}?authSig=${++n}`])),
      expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    }),
  );
  const hass = { connection: {}, callWS } as unknown as HomeAssistant;
  return { hass, callWS };
}

afterEach(() => vi.unstubAllGlobals());

describe("signedUrl", () => {
  it("batches paths of one frame, one command per entry", async () => {
    const { hass, callWS } = signingHass();
    const urls = await Promise.all([signedUrl(hass, P1), signedUrl(hass, P2), signedUrl(hass, P3), signedUrl(hass, P1)]);
    expect(callWS).toHaveBeenCalledTimes(2);
    expect(callWS.mock.calls[0]?.[0]).toEqual({ type: "birdnet_go/media/sign", paths: [P1, P2], entry_id: "e1" });
    expect(callWS.mock.calls[1]?.[0]).toEqual({ type: "birdnet_go/media/sign", paths: [P3], entry_id: "e2" });
    expect(urls[0]).toBe(urls[3]);
    expect(urls[0]).toContain("authSig=");
  });

  it("caches until five minutes before expiry", async () => {
    const { hass, callWS } = signingHass(4 * 60_000);
    await signedUrl(hass, P1);
    await signedUrl(hass, P1);
    expect(callWS).toHaveBeenCalledTimes(2);

    const long = signingHass();
    await signedUrl(long.hass, P1);
    await signedUrl(long.hass, P1);
    expect(long.callWS).toHaveBeenCalledTimes(1);
  });

  it("resolves the signed paths and rejects only those the server left out", async () => {
    const callWS = vi.fn((msg: { paths: string[] }) =>
      Promise.resolve({
        urls: Object.fromEntries(msg.paths.filter((p) => p !== P2).map((p) => [p, `${p}?authSig=1`])),
        expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
      }),
    );
    const hass = { connection: {}, callWS } as unknown as HomeAssistant;
    const [good, bad] = await Promise.allSettled([signedUrl(hass, P1), signedUrl(hass, P2)]);
    expect(callWS).toHaveBeenCalledTimes(1);
    expect(good).toEqual({ status: "fulfilled", value: `${P1}?authSig=1` });
    expect(bad.status).toBe("rejected");
    const reason = (bad as PromiseRejectedResult).reason as { code: string };
    expect(reason.code).toBe(NOT_SIGNED);
    expect(isNotSigned(reason)).toBe(true);
    expect(isNotSigned({ code: "invalid_format" })).toBe(false);
    expect(isNotSigned(null)).toBe(false);
  });

  it("rejects when signing fails", async () => {
    const hass = {
      connection: {},
      callWS: () => Promise.reject({ code: "invalid_format", message: "bad" }),
    } as unknown as HomeAssistant;
    await expect(signedUrl(hass, P1)).rejects.toEqual({ code: "invalid_format", message: "bad" });
  });
});

describe("recoverMedia", () => {
  const stubStatus = (status: number, headers: Record<string, string> = {}) =>
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status, headers }))));

  it("re-signs once after 401", async () => {
    const { hass, callWS } = signingHass();
    const url = await signedUrl(hass, P2);
    stubStatus(401);
    const attempts = newAttempts();
    const first = await recoverMedia(hass, P2, url, attempts);
    expect(first.action).toBe("retry");
    expect(first.action === "retry" && first.url).not.toBe(url);
    expect(callWS).toHaveBeenCalledTimes(2);
    expect((await recoverMedia(hass, P2, url, attempts)).action).toBe("error");
  });

  it("waits on 503 with Retry-After, at least 2 s, up to 5 times", async () => {
    const { hass } = signingHass();
    stubStatus(503, { "Retry-After": "1" });
    const attempts = newAttempts();
    const first = await recoverMedia(hass, P2, "u", attempts);
    expect(first).toEqual({ action: "retry", url: "u", delayMs: 2000, state: "pending" });
    stubStatus(503, { "Retry-After": "7" });
    expect(await recoverMedia(hass, P2, "u", attempts)).toMatchObject({ delayMs: 7000 });
    for (let i = 0; i < 3; i++) await recoverMedia(hass, P2, "u", attempts);
    expect((await recoverMedia(hass, P2, "u", attempts)).action).toBe("error");
  });

  it("reports 404 as missing and retries anything else once", async () => {
    const { hass } = signingHass();
    stubStatus(404);
    expect((await recoverMedia(hass, P2, "u", newAttempts())).action).toBe("missing");
    stubStatus(502);
    const attempts = newAttempts();
    expect(await recoverMedia(hass, P2, "u", attempts)).toMatchObject({ action: "retry", delayMs: 5000 });
    expect((await recoverMedia(hass, P2, "u", attempts)).action).toBe("error");
  });
});
