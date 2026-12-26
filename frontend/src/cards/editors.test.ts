/** Every card's visual editor, and the shared base editor (§15.5). */
import { afterEach, describe, expect, it } from "vitest";
import "../index";
import { tick } from "../components/test-util";
import { defineHaStubs } from "../demo/ha-stubs";
import { createMockHass } from "../demo/mock-hass";
import { withEntries } from "../demo/dashboard";
import type { HaFormSchema, HomeAssistant, LovelaceCardEditor } from "../types/ha";
import { createSchemaEditor, loadHaForm } from "./base-editor";

defineHaStubs();

class FakeHaForm extends HTMLElement {
  schema: HaFormSchema[] = [];
  data: Record<string, unknown> = {};
  computeLabel!: (f: { name: string }) => string;
  computeHelper!: (f: { name: string }) => string | undefined;
}

const mounted: HTMLElement[] = [];
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

type Editor = LovelaceCardEditor & { updateComplete: Promise<boolean> };

async function open(editor: LovelaceCardEditor, config: Record<string, unknown>, hass: HomeAssistant) {
  if (!customElements.get("ha-form")) customElements.define("ha-form", FakeHaForm);
  const el = editor as Editor;
  el.setConfig(config as never);
  el.hass = hass;
  document.body.append(el);
  mounted.push(el);
  await tick(20);
  await el.updateComplete;
  return el.shadowRoot?.querySelector("ha-form") as FakeHaForm | null;
}

const hass = () => createMockHass({ snapshotDelayMs: 0, liveIntervalMs: 0 });

describe.each(["detection", "species", "sources", "activity", "stats", "server"])("%s editor", (key) => {
  it("offers a labelled field for every option and saves only changes", async () => {
    const ctor = customElements.get(`birdnet-go-${key}-card`) as unknown as {
      getConfigElement(): Promise<LovelaceCardEditor>;
    };
    const type = `custom:birdnet-go-${key}-card`;
    const form = await open(await ctor.getConfigElement(), { type }, hass());
    expect(form).not.toBeNull();
    const names = (form as FakeHaForm).schema.map((f) => f.name);
    expect(names[0]).toBe("title");
    expect(names.length).toBeGreaterThan(1);
    // A "" name is a grouping element (grid or expandable), which has no label.
    for (const name of names.filter(Boolean)) {
      // A field without a translation would show its raw name.
      expect((form as FakeHaForm).computeLabel({ name })).not.toBe(name);
      (form as FakeHaForm).computeHelper({ name });
    }

    const seen: unknown[] = [];
    const editor = mounted.at(-1) as HTMLElement;
    editor.addEventListener("config-changed", (ev) => seen.push((ev as CustomEvent).detail.config));
    (form as FakeHaForm).dispatchEvent(
      new CustomEvent("value-changed", { detail: { value: { ...(form as FakeHaForm).data, title: "" } } }),
    );
    expect(seen).toEqual([{ type }]);
  });
});

describe("base editor", () => {
  it("offers the server select only when there is a choice", async () => {
    const two = withEntries(hass(), 2, false);
    const form = await open(createSchemaEditor("bn-test-editor", "stats"), { type: "x" }, two);
    expect(form?.schema.map((f) => f.name)).toEqual(["entry_id", "title"]);
    expect(form?.computeLabel({ name: "unknown_field" })).toBe("unknown_field");
    expect(form?.computeHelper({ name: "unknown_field" })).toBeUndefined();
  });

  it("says so when no server is set up, or the list cannot be read", async () => {
    const none = createSchemaEditor("bn-test-editor", "stats");
    await open(none, { type: "x" }, withEntries(hass(), 0, false));
    expect((none as HTMLElement).shadowRoot?.querySelector(".note")).not.toBeNull();

    const broken = createSchemaEditor("bn-test-editor", "stats");
    const failing = { ...hass(), callWS: () => Promise.reject(new Error("no")) } as HomeAssistant;
    await open(broken, { type: "x" }, failing);
    expect((broken as HTMLElement).shadowRoot?.querySelector(".note")).not.toBeNull();
  });

  it("asks Home Assistant to load ha-form through the card helpers", async () => {
    // ha-form is already defined by now, so this returns at once.
    await expect(loadHaForm()).resolves.toBeUndefined();
  });
});
