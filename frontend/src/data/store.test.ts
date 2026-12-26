import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HassConnection, HassMessage, HomeAssistant } from "../types/ha";
import type { SubscriptionEvent } from "../types/contract";
import { buildSnapshot } from "../demo/fixtures";
import { CLOSE_DELAY_MS, NOT_LOADED_GRACE_MS, getStore, type StoreState } from "./store";

interface Sub {
  message: HassMessage;
  emit: (event: SubscriptionEvent) => void;
  unsubscribed: boolean;
}

function fakeHass(behaviour: (msg: HassMessage, n: number) => "ok" | { code: string; message: string } = () => "ok") {
  const subs: Sub[] = [];
  const connection: HassConnection = {
    sendMessagePromise: vi.fn(),
    subscribeMessage: <T>(callback: (event: T) => void, message: HassMessage) => {
      const result = behaviour(message, subs.length);
      const sub: Sub = { message, emit: (e) => callback(e as T), unsubscribed: false };
      subs.push(sub);
      if (result !== "ok") return Promise.reject(result);
      return Promise.resolve(async () => {
        sub.unsubscribed = true;
      });
    },
  };
  const hass = { connection } as unknown as HomeAssistant;
  return { hass, subs };
}

describe("store", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shares one subscription per connection and entry", async () => {
    const { hass, subs } = fakeHass();
    const a = getStore(hass, "e1");
    expect(getStore(hass, "e1")).toBe(a);
    expect(getStore(hass, "e2")).not.toBe(a);
    a.subscribe(() => undefined);
    a.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(subs).toHaveLength(1);
    expect(subs[0]?.message).toEqual({
      type: "birdnet_go/subscribe",
      entry_id: "e1",
      levels: false,
      pending: false,
    });
  });

  it("omits entry_id when none is given", async () => {
    const { hass, subs } = fakeHass();
    getStore(hass).subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(subs[0]?.message).not.toHaveProperty("entry_id");
  });

  it("applies snapshot and replaces sections on update", async () => {
    const { hass, subs } = fakeHass();
    const states: StoreState[] = [];
    getStore(hass, "e").subscribe((s) => states.push(s));
    expect(states[0]?.status).toBe("connecting");
    await vi.advanceTimersByTimeAsync(0);
    const snapshot = buildSnapshot();
    subs[0]?.emit({ type: "snapshot", snapshot });
    const ready = states.at(-1) as StoreState;
    expect(ready.status).toBe("ready");
    expect(ready.snapshot).toBe(snapshot);

    subs[0]?.emit({ type: "update", changes: { recent: [] } });
    const updated = states.at(-1) as StoreState;
    expect(updated.snapshot?.recent).toEqual([]);
    expect(updated.snapshot?.server).toBe(snapshot.server);
    expect(updated.snapshot).not.toBe(ready.snapshot);
  });

  it("re-subscribes with the union of listener flags", async () => {
    const { hass, subs } = fakeHass();
    const store = getStore(hass, "flags");
    store.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    const off = store.subscribe(() => undefined, { levels: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(subs).toHaveLength(2);
    expect(subs[0]?.unsubscribed).toBe(true);
    expect(subs[1]?.message.levels).toBe(true);
    off();
    await vi.advanceTimersByTimeAsync(0);
    expect(subs).toHaveLength(3);
    expect(subs[2]?.message.levels).toBe(false);
  });

  it("closes 5 s after the last listener leaves", async () => {
    const { hass, subs } = fakeHass();
    const off = getStore(hass, "close").subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    off();
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY_MS - 1);
    expect(subs[0]?.unsubscribed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(subs[0]?.unsubscribed).toBe(true);
  });

  it("a returning listener within 5 s keeps the subscription", async () => {
    const { hass, subs } = fakeHass();
    const store = getStore(hass, "keep");
    const off = store.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    off();
    await vi.advanceTimersByTimeAsync(1000);
    store.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY_MS);
    expect(subs).toHaveLength(1);
    expect(subs[0]?.unsubscribed).toBe(false);
  });

  it("reconnects with backoff after closed: unloaded, keeping the snapshot", async () => {
    const { hass, subs } = fakeHass();
    const states: StoreState[] = [];
    getStore(hass, "reload").subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(0);
    subs[0]?.emit({ type: "snapshot", snapshot: buildSnapshot() });
    subs[0]?.emit({ type: "closed", reason: "unloaded" });
    expect(states.at(-1)?.status).toBe("reconnecting");
    expect(states.at(-1)?.snapshot).not.toBeNull();
    await vi.advanceTimersByTimeAsync(999);
    expect(subs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(subs).toHaveLength(2);
  });

  it("treats not_found, entry_required and unknown_command as terminal", async () => {
    for (const code of ["not_found", "entry_required", "unknown_command"]) {
      const { hass, subs } = fakeHass(() => ({ code, message: "x" }));
      const states: StoreState[] = [];
      getStore(hass, code).subscribe((s) => states.push(s));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(states.at(-1)?.status).toBe("error");
      expect(states.at(-1)?.error?.code).toBe(code);
      expect(subs).toHaveLength(1);
    }
  });

  it("retries not_loaded and turns it into an error after 60 s", async () => {
    let fail = true;
    const { hass, subs } = fakeHass(() => (fail ? { code: "not_loaded", message: "x" } : "ok"));
    const states: StoreState[] = [];
    getStore(hass, "nl").subscribe((s) => states.push(s));
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.status).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(NOT_LOADED_GRACE_MS + 30_000);
    expect(states.at(-1)?.status).toBe("error");
    expect(states.at(-1)?.error?.code).toBe("not_loaded");
    const attempts = subs.length;
    expect(attempts).toBeGreaterThan(4);
    fail = false;
    await vi.advanceTimersByTimeAsync(30_000);
    subs.at(-1)?.emit({ type: "snapshot", snapshot: buildSnapshot() });
    expect(states.at(-1)?.status).toBe("ready");
  });

  it("retry() recovers from a generic error", async () => {
    let fail = true;
    const { hass, subs } = fakeHass(() => (fail ? { code: "unavailable", message: "x" } : "ok"));
    const store = getStore(hass, "retry");
    store.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.state.status).toBe("error");
    fail = false;
    store.retry();
    expect(store.state.status).toBe("connecting");
    await vi.advanceTimersByTimeAsync(0);
    subs.at(-1)?.emit({ type: "snapshot", snapshot: buildSnapshot() });
    expect(store.state.status).toBe("ready");
  });

  it("stores levels and pending events", async () => {
    const { hass, subs } = fakeHass();
    const store = getStore(hass, "lp");
    store.subscribe(() => undefined, { levels: true, pending: true });
    await vi.advanceTimersByTimeAsync(0);
    subs[0]?.emit({ type: "levels", levels: { deck: { level: 12, clipping: false } } });
    subs[0]?.emit({ type: "pending", pending: [] });
    expect(store.state.levels.deck?.level).toBe(12);
    expect(store.state.pending).toEqual([]);
  });
});
