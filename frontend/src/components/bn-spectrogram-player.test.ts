import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./bn-spectrogram-player";
import type { BnSpectrogramPlayer } from "./bn-spectrogram-player";
import { activePlayback } from "./playback";
import { mount, testHass, tick, unmountAll } from "./test-util";
import type { HomeAssistant } from "../types/ha";

let hass: HomeAssistant;
beforeEach(() => {
  hass = testHass();
});
afterEach(unmountAll);

const SPECTROGRAM = "/api/birdnet_go/e/media/spectrogram/85001";
const AUDIO = "/api/birdnet_go/e/media/audio/85001";

const surface = (el: Element) => el.shadowRoot?.querySelector<HTMLElement>(".surface") ?? null;

function report(el: Element, selector: "img" | "audio", state: string): void {
  el.shadowRoot
    ?.querySelector(selector)
    ?.dispatchEvent(new CustomEvent("bn-media-state", { detail: { state, path: null } }));
}

/** Give the element's <audio> a controllable clock, as a browser would. */
function fakeAudio(el: BnSpectrogramPlayer, duration = 31): HTMLAudioElement {
  const audio = el.shadowRoot?.querySelector("audio") as HTMLAudioElement;
  let time = 0;
  let paused = true;
  let ended = false;
  Object.defineProperties(audio, {
    duration: { configurable: true, get: () => duration },
    ended: { configurable: true, get: () => ended },
    paused: { configurable: true, get: () => paused },
    currentTime: {
      configurable: true,
      get: () => time,
      set: (value: number) => {
        time = value;
      },
    },
  });
  audio.play = () => {
    paused = false;
    ended = false;
    audio.dispatchEvent(new Event("play"));
    return Promise.resolve();
  };
  audio.pause = () => {
    if (paused) return;
    paused = true;
    audio.dispatchEvent(new Event("pause"));
  };
  (audio as unknown as { finish(): void }).finish = () => {
    ended = true;
    paused = true;
    audio.dispatchEvent(new Event("pause"));
    audio.dispatchEvent(new Event("ended"));
  };
  audio.dispatchEvent(new Event("loadedmetadata"));
  return audio;
}

async function ready(props: Partial<BnSpectrogramPlayer> = {}): Promise<{ el: BnSpectrogramPlayer; audio: HTMLAudioElement }> {
  const el = await mount("bn-spectrogram-player", { hass, spectrogram: SPECTROGRAM, audio: AUDIO, ...props });
  report(el, "img", "loaded");
  const audio = fakeAudio(el);
  await el.updateComplete;
  return { el, audio };
}

describe("bn-spectrogram-player", () => {
  it("is a slider band with a play button and the clip length", async () => {
    const { el } = await ready({ label: "Recording of American Crow" });
    const band = surface(el);
    expect(band?.classList.contains("band")).toBe(true);
    expect(band?.getAttribute("role")).toBe("slider");
    expect(band?.getAttribute("tabindex")).toBe("0");
    expect(band?.getAttribute("aria-label")).toBe("Recording of American Crow");
    expect(band?.getAttribute("aria-valuemax")).toBe("31");
    expect(band?.getAttribute("aria-valuetext")).toBe("Paused, 0:00 of 0:31");
    expect(el.shadowRoot?.querySelector(".button")).not.toBeNull();
    expect(el.shadowRoot?.querySelector(".time")?.textContent).toBe("0:31");
    expect(el.shadowRoot?.querySelector(".playhead")).toBeNull();
    expect(el.getAttribute("state")).toBe("ready");
  });

  it("never puts an unsigned path in the DOM", async () => {
    const { el } = await ready();
    await tick(80);
    for (const node of el.shadowRoot?.querySelectorAll("img, audio") ?? []) {
      expect(node.getAttribute("src") ?? "").not.toContain("/api/birdnet_go/");
    }
    const signed = (hass as unknown as { mockLog: { messages: { type: string }[] } }).mockLog.messages;
    expect(signed.some((m) => m.type === "birdnet_go/media/sign")).toBe(true);
  });

  it("plays on press, shows the playhead and elapsed time, and pauses on the button", async () => {
    const { el, audio } = await ready();
    const events: string[] = [];
    el.addEventListener("bn-playback", (ev) => events.push(ev.detail.state));
    surface(el)?.click();
    await el.updateComplete;
    expect(el.isPlaying).toBe(true);
    audio.currentTime = 4;
    audio.dispatchEvent(new Event("timeupdate"));
    await el.updateComplete;
    expect(el.shadowRoot?.querySelector(".time")?.textContent).toBe("0:04 / 0:31");
    expect(el.shadowRoot?.querySelector(".playhead")).not.toBeNull();
    expect(surface(el)?.getAttribute("aria-valuenow")).toBe("4");
    expect(surface(el)?.getAttribute("aria-valuetext")).toBe("Playing, 0:04 of 0:31");
    expect(Number(surface(el)?.style.getPropertyValue("--bn-progress"))).toBeCloseTo(4 / 31, 3);

    el.shadowRoot?.querySelector<HTMLElement>(".button")?.click();
    await el.updateComplete;
    expect(el.isPlaying).toBe(false);
    expect(el.hasStarted).toBe(true);
    expect(events).toEqual(["playing", "paused"]);
  });

  it("seeks when the band is pressed while playing", async () => {
    const { el, audio } = await ready();
    el.play();
    await el.updateComplete;
    const band = surface(el) as HTMLElement;
    band.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 100, right: 400, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    band.dispatchEvent(new MouseEvent("click", { clientX: 200, bubbles: true, composed: true }));
    expect(audio.currentTime).toBeCloseTo(15.5, 5);
    expect(el.isPlaying).toBe(true);
  });

  it("answers the keyboard: Space toggles, arrows seek a second, Home and End jump", async () => {
    const { el, audio } = await ready();
    const key = (k: string) => {
      const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
      surface(el)?.dispatchEvent(ev);
      return ev;
    };
    expect(key(" ").defaultPrevented).toBe(true);
    expect(el.isPlaying).toBe(true);
    key("ArrowRight");
    key("ArrowRight");
    expect(audio.currentTime).toBe(2);
    key("ArrowLeft");
    expect(audio.currentTime).toBe(1);
    key("ArrowLeft");
    key("ArrowLeft");
    expect(audio.currentTime).toBe(0);
    key("End");
    expect(audio.currentTime).toBe(31);
    key("Home");
    expect(audio.currentTime).toBe(0);
    key("Enter");
    expect(el.isPlaying).toBe(false);
    expect(key("a").defaultPrevented).toBe(false);
  });

  it("returns to the start when the clip ends", async () => {
    const { el, audio } = await ready();
    const events: string[] = [];
    el.addEventListener("bn-playback", (ev) => events.push(ev.detail.state));
    el.play();
    audio.currentTime = 30;
    audio.dispatchEvent(new Event("timeupdate"));
    (audio as unknown as { finish(): void }).finish();
    await el.updateComplete;
    expect(el.isPlaying).toBe(false);
    expect(el.hasStarted).toBe(false);
    expect(el.shadowRoot?.querySelector(".playhead")).toBeNull();
    expect(events).toEqual(["playing", "ended"]);
    expect(activePlayback()).toBeNull();
  });

  it("lets only one clip play at a time", async () => {
    const first = await ready();
    const second = await ready();
    first.el.play();
    expect(first.el.isPlaying).toBe(true);
    second.el.play();
    expect(second.el.isPlaying).toBe(true);
    expect(first.el.isPlaying).toBe(false);
    expect(activePlayback()).toBe(second.el);
  });

  it("is a plain image without audio", async () => {
    const el = await mount("bn-spectrogram-player", { hass, spectrogram: SPECTROGRAM, audio: null, label: "American Crow" });
    report(el, "img", "loaded");
    await el.updateComplete;
    const band = surface(el);
    expect(band?.getAttribute("role")).toBe("img");
    expect(band?.getAttribute("aria-label")).toBe("Spectrogram: American Crow");
    expect(band?.hasAttribute("tabindex")).toBe(false);
    expect(el.shadowRoot?.querySelector(".button")).toBeNull();
    expect(el.shadowRoot?.querySelector("audio")).toBeNull();
  });

  it("is a slim play bar with audio only", async () => {
    const el = await mount("bn-spectrogram-player", { hass, spectrogram: null, audio: AUDIO });
    fakeAudio(el);
    await el.updateComplete;
    expect(surface(el)?.classList.contains("bar")).toBe(true);
    expect(surface(el)?.getAttribute("role")).toBe("slider");
    expect(el.shadowRoot?.querySelector(".rail")).not.toBeNull();
    expect(el.shadowRoot?.querySelector("img")).toBeNull();
  });

  it("falls back to the bar when the spectrogram is missing but the clip is there", async () => {
    const { el } = await ready();
    report(el, "img", "missing");
    await el.updateComplete;
    expect(surface(el)?.classList.contains("bar")).toBe(true);
    expect(el.getAttribute("state")).toBe("ready");
  });

  it("says the recording is still being saved (503)", async () => {
    const el = await mount("bn-spectrogram-player", { hass, spectrogram: SPECTROGRAM, audio: AUDIO });
    const states: string[] = [];
    el.addEventListener("bn-player-state", (ev) => states.push(ev.detail.state));
    report(el, "img", "pending");
    await el.updateComplete;
    expect(el.getAttribute("state")).toBe("pending");
    expect(el.shadowRoot?.querySelector(".pending")?.textContent?.trim()).toBe("Recording is still being saved");
    expect(el.shadowRoot?.querySelector(".button")).toBeNull();
    expect(surface(el)?.hasAttribute("role")).toBe(false);
    // It loads by itself when the clip is ready.
    report(el, "img", "loaded");
    await el.updateComplete;
    expect(el.getAttribute("state")).toBe("ready");
    expect(el.shadowRoot?.querySelector(".pending")).toBeNull();
    expect(states).toEqual(["pending", "ready"]);
  });

  it("hides itself when the recording is missing (404)", async () => {
    const el = await mount("bn-spectrogram-player", { hass, spectrogram: SPECTROGRAM, audio: AUDIO });
    report(el, "img", "missing");
    report(el, "audio", "missing");
    await el.updateComplete;
    expect(el.getAttribute("state")).toBe("missing");
    expect(surface(el)).toBeNull();
    const none = await mount("bn-spectrogram-player", { hass });
    expect(none.getAttribute("state")).toBe("missing");
  });

  it("does not play while disabled", async () => {
    const { el } = await ready({ disabled: true });
    expect(surface(el)?.getAttribute("role")).toBe("img");
    expect(el.shadowRoot?.querySelector(".button")).toBeNull();
    surface(el)?.click();
    expect(el.isPlaying).toBe(false);
  });

  it("stops and resets when it is given another clip", async () => {
    const { el, audio } = await ready();
    el.play();
    audio.currentTime = 5;
    audio.dispatchEvent(new Event("timeupdate"));
    el.spectrogram = "/api/birdnet_go/e/media/spectrogram/85002";
    el.audio = "/api/birdnet_go/e/media/audio/85002";
    await el.updateComplete;
    expect(el.isPlaying).toBe(false);
    expect(el.hasStarted).toBe(false);
    expect(el.playerState).toBe("loading");
  });

  it("stops when it leaves the page", async () => {
    const { el, audio } = await ready();
    const pause = vi.spyOn(audio, "pause");
    el.play();
    el.remove();
    expect(pause).toHaveBeenCalled();
    expect(activePlayback()).toBeNull();
  });
});
