import { html, nothing, render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeAssistant } from "../types/ha";
import { signedSrc, type MediaState } from "./media-directive";
import { setMediaHass } from "./media";

const PATH = "/api/birdnet_go/e1/media/spectrogram/1";

function signingHass() {
  let n = 0;
  const callWS = vi.fn((msg: { paths: string[] }) =>
    Promise.resolve({
      urls: Object.fromEntries(msg.paths.map((p) => [p, `${p}?authSig=${++n}`])),
      expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
    }),
  );
  return { hass: { connection: {}, callWS } as unknown as HomeAssistant, callWS };
}

function harness() {
  const container = document.createElement("div");
  document.body.append(container);
  const states: MediaState[] = [];
  const show = (path: string | null, hass?: HomeAssistant) =>
    render(
      html`<img @bn-media-state=${(e: CustomEvent) => states.push(e.detail.state)} src=${signedSrc(path, hass)} />`,
      container,
    );
  const img = () => container.querySelector("img") as HTMLImageElement;
  return { container, states, show, img };
}

const flush = () => vi.advanceTimersByTimeAsync(100);
const stubStatus = (status: number) =>
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status }))));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("signedSrc", () => {
  it("signs the path, sets src and reports loading then loaded", async () => {
    vi.useFakeTimers();
    const { hass } = signingHass();
    const h = harness();
    h.show(PATH, hass);
    await flush();
    expect(h.img().getAttribute("src")).toBe(`${PATH}?authSig=1`);
    h.img().dispatchEvent(new Event("load"));
    expect(h.states).toEqual(["loading", "loaded"]);
    // The same path again keeps the URL without signing again.
    h.show(PATH, hass);
    expect(h.img().getAttribute("src")).toBe(`${PATH}?authSig=1`);
    h.show(null, hass);
    expect(h.img().hasAttribute("src")).toBe(false);
  });

  it("reports missing, without a warning, for a path the server will not sign", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const hass = {
      connection: {},
      callWS: () => Promise.resolve({ urls: {}, expires_at: new Date(Date.now() + 3600_000).toISOString() }),
    } as unknown as HomeAssistant;
    const h = harness();
    h.show(PATH, hass);
    await flush();
    expect(h.img().hasAttribute("src")).toBe(false);
    expect(h.states).toEqual(["loading", "missing"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("reports missing for a 404", async () => {
    vi.useFakeTimers();
    stubStatus(404);
    const h = harness();
    h.show(PATH, signingHass().hass);
    await flush();
    h.img().dispatchEvent(new Event("error"));
    await flush();
    expect(h.states.at(-1)).toBe("missing");
  });

  it("retries the same URL after other failures", async () => {
    vi.useFakeTimers();
    stubStatus(500);
    const h = harness();
    h.show(PATH, signingHass().hass);
    await flush();
    const url = h.img().getAttribute("src");
    h.img().dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(5100);
    expect(h.img().getAttribute("src")).toBe(url);
    h.img().dispatchEvent(new Event("error"));
    await flush();
    expect(h.states.at(-1)).toBe("error");
  });

  it("reports an error without hass or when signing fails", async () => {
    vi.useFakeTimers();
    setMediaHass(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const none = harness();
    none.show(PATH);
    expect(none.states).toEqual(["error"]);

    const bad = harness();
    bad.show(PATH, { connection: {}, callWS: () => Promise.reject(new Error("no")) } as unknown as HomeAssistant);
    await flush();
    expect(bad.states).toEqual(["loading", "error"]);
  });

  it("restores the URL when reconnected", async () => {
    vi.useFakeTimers();
    const { hass } = signingHass();
    const container = document.createElement("div");
    const part = render(html`<img src=${signedSrc(PATH, hass)} />`, container);
    await flush();
    part.setConnected(false);
    part.setConnected(true);
    expect(container.querySelector("img")?.getAttribute("src")).toContain("authSig=");
    render(nothing, container);
  });
});
