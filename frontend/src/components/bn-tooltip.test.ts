import { afterEach, describe, expect, it, vi } from "vitest";
import "./bn-tooltip";
import { TOOLTIP_HOVER_DELAY_MS } from "./bn-tooltip";
import type { BnTooltip } from "./bn-tooltip";
import { tick, unmountAll } from "./test-util";

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const el of hosts.splice(0)) el.remove();
  unmountAll();
  vi.useRealTimers();
});

async function anchored(): Promise<{ button: HTMLButtonElement; tip: BnTooltip }> {
  const button = document.createElement("button");
  const tip = document.createElement("bn-tooltip");
  tip.text = "Tuesday: 199 detections";
  button.append(tip);
  document.body.append(button);
  hosts.push(button);
  await tip.updateComplete;
  return { button, tip };
}

/** Focus as the keyboard does: the element matches `:focus-visible`. */
function keyboardFocus(el: HTMLElement): void {
  const matches = el.matches.bind(el);
  el.matches = (selector: string) => (selector === ":focus-visible" ? true : matches(selector));
  el.dispatchEvent(new FocusEvent("focusin"));
}

/** Focus as a mouse press does: focused, but not `:focus-visible`. */
function pointerFocus(el: HTMLElement): void {
  const matches = el.matches.bind(el);
  el.matches = (selector: string) => (selector === ":focus-visible" ? false : matches(selector));
  el.dispatchEvent(new FocusEvent("focusin"));
}

describe("bn-tooltip", () => {
  it("opens on keyboard focus and closes on blur", async () => {
    const { button, tip } = await anchored();
    expect(tip.open).toBe(false);
    pointerFocus(button);
    expect(tip.open).toBe(false);
    keyboardFocus(button);
    expect(tip.open).toBe(true);
    await tip.updateComplete;
    const box = tip.shadowRoot?.querySelector(".tip");
    expect(box?.hasAttribute("data-open")).toBe(true);
    expect(box?.textContent?.trim()).toBe("Tuesday: 199 detections");
    // Hidden from assistive tech: the anchor's own label carries the text.
    expect(box?.getAttribute("aria-hidden")).toBe("true");
    button.dispatchEvent(new FocusEvent("focusout"));
    expect(tip.open).toBe(false);
  });

  it("opens after a short rest on mouse hover, never on touch", async () => {
    vi.useFakeTimers();
    const { button, tip } = await anchored();
    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    expect(tip.open).toBe(false);
    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 1);
    expect(tip.open).toBe(true);
    button.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    expect(tip.open).toBe(false);

    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "touch" }));
    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS + 1);
    expect(tip.open).toBe(false);
  });

  it("does not open when the pointer leaves before the delay", async () => {
    vi.useFakeTimers();
    const { button, tip } = await anchored();
    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    button.dispatchEvent(new PointerEvent("pointerleave", { pointerType: "mouse" }));
    vi.advanceTimersByTime(TOOLTIP_HOVER_DELAY_MS * 2);
    expect(tip.open).toBe(false);
  });

  it("closes on Escape and on scroll", async () => {
    const { button, tip } = await anchored();
    keyboardFocus(button);
    expect(tip.open).toBe(true);
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(tip.open).toBe(false);
    keyboardFocus(button);
    expect(tip.open).toBe(true);
    window.dispatchEvent(new Event("scroll"));
    expect(tip.open).toBe(false);
  });

  it("manual: listens to nothing and is driven by show() and hide()", async () => {
    const wrap = document.createElement("div");
    const mark = document.createElement("span");
    const tip = document.createElement("bn-tooltip");
    tip.manual = true;
    wrap.append(mark, tip);
    document.body.append(wrap);
    hosts.push(wrap);
    await tip.updateComplete;
    wrap.dispatchEvent(new FocusEvent("focusin"));
    expect(tip.open).toBe(false);
    tip.show(mark, "7 to 8 AM: 22 detections");
    await tip.updateComplete;
    await tick();
    expect(tip.open).toBe(true);
    expect(tip.shadowRoot?.querySelector(".tip")?.textContent?.trim()).toBe("7 to 8 AM: 22 detections");
    tip.hide();
    expect(tip.open).toBe(false);
  });

  it("closes when it is removed", async () => {
    const { button, tip } = await anchored();
    keyboardFocus(button);
    expect(tip.open).toBe(true);
    tip.remove();
    expect(tip.open).toBe(false);
  });
});
