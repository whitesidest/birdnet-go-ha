import { describe, expect, it } from "vitest";
import "./index";
import { generateDashboard, generateView, slugify, ADD_INTEGRATION_URL } from "./index";
import { createMockHass } from "../demo/mock-hass";
import { DEMO_ENTRY_ID } from "../demo/fixtures";
import type { EntrySummary, StrategyConfig } from "../types/contract";
import type { HassMessage, HomeAssistant } from "../types/ha";

type Config = Record<string, unknown>;
type Section = { type: string; cards: Config[] };

const entry = (id: string, title: string, extra: Partial<EntrySummary> = {}): EntrySummary => ({
  entry_id: id,
  title,
  loaded: true,
  access_mode: "password",
  version: "20260716",
  ...extra,
});

/** A mocked hass whose `birdnet_go/entries` answers `entries`, or rejects with `error`. */
function hassWith(entries: EntrySummary[] | { code: string; message: string }): HomeAssistant & {
  calls: HassMessage[];
} {
  const hass = createMockHass({ liveIntervalMs: 0 });
  const calls: HassMessage[] = [];
  const callWS = <T>(message: HassMessage): Promise<T> => {
    calls.push(message);
    if (message.type !== "birdnet_go/entries") return Promise.reject({ code: "unknown_command", message: "" });
    return Array.isArray(entries) ? Promise.resolve({ entries } as T) : Promise.reject(entries);
  };
  return Object.assign(hass, { callWS, calls });
}

const view = (config: Partial<StrategyConfig>, hass: HomeAssistant) =>
  generateView({ type: "custom:birdnet-go", ...config }, hass);

const sections = (v: Config) => v.sections as Section[];
const headings = (v: Config) => sections(v).map((s) => s.cards[0]?.heading);
const cardTypes = (v: Config) =>
  sections(v).flatMap((s) => s.cards.filter((c) => c.type !== "heading").map((c) => c.type));

const ALL_CARDS = [
  "custom:birdnet-go-detection-card",
  "custom:birdnet-go-stats-card",
  "custom:birdnet-go-species-card",
  "custom:birdnet-go-activity-card",
  "custom:birdnet-go-sources-card",
  "custom:birdnet-go-server-card",
];

describe("view strategy", () => {
  it("registers both strategy elements with a static generate", () => {
    for (const tag of ["ll-strategy-view-birdnet-go", "ll-strategy-dashboard-birdnet-go"]) {
      const ctor = customElements.get(tag) as unknown as { generate?: unknown };
      expect(typeof ctor.generate).toBe("function");
    }
  });

  it("builds the documented sections layout from the demo mock", async () => {
    const v = await view({}, createMockHass({ liveIntervalMs: 0 }));
    expect(v.type).toBe("sections");
    expect(v.max_columns).toBe(3);
    expect(v.title).toBe("BirdNET-Go");
    expect(v.icon).toBe("mdi:bird");
    expect(headings(v)).toEqual(["Now", "Today", "Station"]);
    expect(sections(v).map((s) => s.cards.map((c) => c.type))).toEqual([
      ["heading", "custom:birdnet-go-detection-card", "custom:birdnet-go-stats-card"],
      ["heading", "custom:birdnet-go-species-card", "custom:birdnet-go-activity-card"],
      ["heading", "custom:birdnet-go-sources-card", "custom:birdnet-go-server-card"],
    ]);
    for (const s of sections(v)) {
      expect(s.type).toBe("grid");
      expect(s.cards[0]).toMatchObject({ type: "heading", heading_style: "title" });
      for (const card of s.cards.slice(1)) expect(card.entry_id).toBe(DEMO_ENTRY_ID);
    }
  });

  it("uses the only entry without being told", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    const v = await view({}, hass);
    expect(v.title).toBe("Backyard");
    expect(cardTypes(v)).toEqual(ALL_CARDS);
    expect(sections(v)[0]?.cards[1]?.entry_id).toBe("A");
  });

  it("with several servers uses entry_id, else the first loaded one", async () => {
    const entries = [entry("A", "Cabin", { loaded: false, access_mode: null }), entry("B", "Backyard"), entry("C", "Shore")];
    const first = await view({}, hassWith(entries));
    expect(first.title).toBe("Backyard");
    expect(sections(first)[0]?.cards[1]?.entry_id).toBe("B");

    const chosen = await view({ entry_id: "C" }, hassWith(entries));
    expect(chosen.title).toBe("Shore");
    for (const s of sections(chosen)) for (const c of s.cards.slice(1)) expect(c.entry_id).toBe("C");

    const noneLoaded = await view({}, hassWith([entry("A", "Cabin", { loaded: false })]));
    expect(noneLoaded.title).toBe("Cabin");
  });

  it("hides cards, and drops a section once all its cards are hidden", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    const v = await view({ hide: ["server", "detection", "stats"] }, hass);
    expect(headings(v)).toEqual(["Today", "Station"]);
    expect(cardTypes(v)).toEqual([
      "custom:birdnet-go-species-card",
      "custom:birdnet-go-activity-card",
      "custom:birdnet-go-sources-card",
    ]);
  });

  it("ignores unknown hide values and a malformed hide", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    expect(cardTypes(await view({ hide: ["nope" as never] }, hass))).toEqual(ALL_CARDS);
    expect(cardTypes(await view({ hide: "server" as never }, hass))).toEqual(ALL_CARDS);
  });

  it("explains itself when every card is hidden", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    const v = await view({ hide: ["detection", "stats", "species", "activity", "sources", "server"] }, hass);
    expect(sections(v)).toHaveLength(1);
    expect(sections(v)[0]?.cards[0]?.type).toBe("markdown");
    expect(String(sections(v)[0]?.cards[0]?.content)).toContain("hide");
  });

  it("leaves out the sources card in guest mode", async () => {
    const v = await view({}, hassWith([entry("A", "Backyard", { access_mode: "guest" })]));
    expect(cardTypes(v)).not.toContain("custom:birdnet-go-sources-card");
    expect(cardTypes(v)).toContain("custom:birdnet-go-server-card");
  });

  it("merges per-card options, which cannot change type or entry", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    const v = await view(
      {
        title: "Birds",
        icon: "mdi:feather",
        cards: {
          species: { rows: 12, period: "week" },
          activity: { view: "week", type: "custom:other", entry_id: "X" } as never,
        },
      },
      hass,
    );
    expect(v.title).toBe("Birds");
    expect(v.icon).toBe("mdi:feather");
    const all = sections(v).flatMap((s) => s.cards);
    expect(all.find((c) => c.type === "custom:birdnet-go-species-card")).toEqual({
      type: "custom:birdnet-go-species-card",
      entry_id: "A",
      rows: 12,
      period: "week",
    });
    expect(all.find((c) => c.type === "custom:birdnet-go-activity-card")).toMatchObject({
      entry_id: "A",
      view: "week",
    });
    expect(all.some((c) => c.type === "custom:other")).toBe(false);
  });

  it("shows how to add the integration when there is no entry", async () => {
    for (const hass of [hassWith([]), hassWith({ code: "unknown_command", message: "Unknown command." })]) {
      const v = await view({}, hass);
      expect(v.type).toBe("sections");
      const card = sections(v)[0]?.cards[0] as Config;
      expect(card.type).toBe("markdown");
      expect(card.content).toContain("Connect a BirdNET-Go server");
      expect(card.content).toContain(ADD_INTEGRATION_URL);
    }
  });

  it("names the servers to choose from when entry_id matches none", async () => {
    const v = await view({ entry_id: "GONE" }, hassWith([entry("A", "Back*yard"), entry("B", "Shore")]));
    const content = String(sections(v)[0]?.cards[0]?.content);
    expect(content).toContain("`GONE`");
    expect(content).toContain("**Back\\*yard**: `A`");
    expect(content).toContain("**Shore**: `B`");
  });

  it("reports a failed entry list, but still shows a named server", async () => {
    const error = { code: "home_assistant_error", message: "Boom" };
    const v = await view({}, hassWith(error));
    expect(String(sections(v)[0]?.cards[0]?.content)).toContain("Boom");

    const named = await view({ entry_id: "A" }, hassWith(error));
    expect(cardTypes(named)).toEqual(ALL_CARDS);
  });
});

describe("dashboard strategy", () => {
  const dashboard = (config: Partial<StrategyConfig>, hass: HomeAssistant) =>
    generateDashboard({ type: "custom:birdnet-go", ...config }, hass);
  type Dashboard = { title: string; views: Config[] };

  it("makes one view strategy per server, each its own tab", async () => {
    const entries = [entry("A", "Backyard"), entry("B", "Lake Cabin"), entry("C", "Backyard")];
    const d = (await dashboard({ hide: ["server"], cards: { species: { rows: 4 } } }, hassWith(entries))) as Dashboard;
    expect(d.title).toBe("BirdNET-Go");
    expect(d.views).toEqual([
      {
        title: "Backyard",
        icon: "mdi:bird",
        path: "backyard",
        strategy: { type: "custom:birdnet-go", entry_id: "A", hide: ["server"], cards: { species: { rows: 4 } } },
      },
      {
        title: "Lake Cabin",
        icon: "mdi:bird",
        path: "lake-cabin",
        strategy: { type: "custom:birdnet-go", entry_id: "B", hide: ["server"], cards: { species: { rows: 4 } } },
      },
      {
        title: "Backyard",
        icon: "mdi:bird",
        path: "backyard-2",
        strategy: { type: "custom:birdnet-go", entry_id: "C", hide: ["server"], cards: { species: { rows: 4 } } },
      },
    ]);
  });

  it("keeps only the server named by entry_id, with the given title and icon", async () => {
    const entries = [entry("A", "Backyard"), entry("B", "Lake Cabin")];
    const d = (await dashboard({ entry_id: "B", title: "Birds", icon: "mdi:feather" }, hassWith(entries))) as Dashboard;
    expect(d.views).toEqual([
      {
        title: "Birds",
        icon: "mdi:feather",
        path: "lake-cabin",
        strategy: { type: "custom:birdnet-go", entry_id: "B", title: "Birds", icon: "mdi:feather" },
      },
    ]);
  });

  it("each generated view resolves to the full layout", async () => {
    const hass = hassWith([entry("A", "Backyard"), entry("B", "Lake Cabin")]);
    const d = (await dashboard({}, hass)) as Dashboard;
    for (const v of d.views) {
      const generated = await generateView(v.strategy as StrategyConfig, hass);
      expect(generated.title).toBe(v.title);
      expect(cardTypes(generated)).toEqual(ALL_CARDS);
    }
  });

  it("shows one explanatory view with no entry, an unknown entry or an error", async () => {
    const none = (await dashboard({}, hassWith([]))) as Dashboard;
    expect(none.views).toHaveLength(1);
    expect(JSON.stringify(none.views[0])).toContain("Connect a BirdNET-Go server");

    const unknown = (await dashboard({ entry_id: "Z" }, hassWith([entry("A", "Backyard")]))) as Dashboard;
    expect(JSON.stringify(unknown.views[0])).toContain("`Z`");

    const failed = (await dashboard({}, hassWith({ code: "x", message: "Boom" }))) as Dashboard;
    expect(JSON.stringify(failed.views[0])).toContain("Boom");
  });

  it("asks for the entry list once per load", async () => {
    const hass = hassWith([entry("A", "Backyard")]);
    const d = (await dashboard({}, hass)) as Dashboard;
    await generateView(d.views[0]?.strategy as StrategyConfig, hass);
    expect(hass.calls.filter((m) => m.type === "birdnet_go/entries")).toHaveLength(1);
  });
});

describe("slugify", () => {
  it("makes URL-safe view paths", () => {
    expect(slugify("Lake Cabin")).toBe("lake-cabin");
    expect(slugify("Café Élan!")).toBe("cafe-elan");
    expect(slugify("  --  ")).toBe("");
  });
});

describe("examples/dashboard.yaml", () => {
  it("writes out the same sections and cards as the strategy", async () => {
    const { readFileSync } = await import("node:fs");
    // vitest runs from frontend/.
    const yaml = readFileSync(`${process.cwd()}/../examples/dashboard.yaml`, "utf8");
    // Uncommented `- type:` lines, in order: sections and their cards.
    const types = [...yaml.matchAll(/^\s*- type: (\S+)/gm)].map((m) => m[1]);
    const headingTexts = [...yaml.matchAll(/^\s*heading: (\S+)/gm)].map((m) => m[1]);
    const v = await view({}, hassWith([entry("A", "Backyard")]));
    const expected = sections(v).flatMap((s) => [s.type, ...s.cards.map((c) => c.type)]);
    expect(types).toEqual(expected);
    expect(headingTexts).toEqual(headings(v));
    expect(yaml).toMatch(/max_columns: 3/);
  });
});
