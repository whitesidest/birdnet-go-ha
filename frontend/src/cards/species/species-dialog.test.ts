import { afterEach, describe, expect, it, vi } from "vitest";
import "./index";
import { showSpeciesDialog } from "./dialog";
import { RANGE_DAYS, RECORDINGS_PAGE, type BirdnetGoSpeciesDialog } from "./species-dialog";
import { clearCommandCache } from "../../data/commands";
import { defineHaStubs } from "../../demo/ha-stubs";
import { DEMO_ENTRY_ID } from "../../demo/fixtures";
import { createMockHass, type MockHassOptions } from "../../demo/mock-hass";
import type { HassMessage, HomeAssistant } from "../../types/ha";
import type { BnSpeciesImage } from "../../components/bn-species-image";
import type { BnStatTile } from "../../components/bn-stat-tile";
import type { BnDayRibbon } from "../../components/bn-day-ribbon";
import type { BnSpectrogramPlayer } from "../../components/bn-spectrogram-player";

defineHaStubs();

type MockHass = ReturnType<typeof createMockHass>;

afterEach(() => {
  document.querySelectorAll("birdnet-go-species-dialog").forEach((el) => el.remove());
  document.querySelector("home-assistant")?.remove();
  vi.restoreAllMocks();
});

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function makeHass(options: MockHassOptions = {}, patch?: (hass: MockHass) => void): MockHass {
  const hass = createMockHass({ snapshotDelayMs: 0, liveIntervalMs: 0, ...options });
  hass.locale = { ...hass.locale, language: "en", time_format: "12" };
  patch?.(hass);
  clearCommandCache(hass);
  return hass;
}

async function open(
  scientificName = "Corvus brachyrhynchos",
  hass: HomeAssistant = makeHass(),
): Promise<BirdnetGoSpeciesDialog> {
  const opener = document.createElement("div") as HTMLDivElement & { hass?: HomeAssistant };
  opener.hass = hass;
  document.body.append(opener);
  showSpeciesDialog(opener, { entryId: DEMO_ENTRY_ID, scientificName });
  opener.remove();
  const dialog = document.querySelector("birdnet-go-species-dialog") as BirdnetGoSpeciesDialog;
  await wait();
  await dialog.updateComplete;
  return dialog;
}

const root = (d: BirdnetGoSpeciesDialog) => d.shadowRoot as ShadowRoot;
const sent = (hass: MockHass, type: string) => hass.mockLog.messages.filter((m) => m.type === type);

/** Make one command fail. */
const failing =
  (type: string) =>
  (hass: MockHass): void => {
    const original = hass.callWS;
    hass.callWS = (<T>(message: HassMessage) =>
      message.type === type
        ? Promise.reject({ code: "unavailable", message: "down" })
        : original<T>(message)) as typeof hass.callWS;
  };

describe("species dialog", () => {
  it("opens with the field-guide name, photo and credit", async () => {
    const dialog = await open();
    expect(root(dialog).querySelector("dialog")?.open).toBe(true);
    const name = root(dialog).querySelector("bn-species-name");
    expect(name?.species?.common_name).toBe("American Crow");
    expect(name?.getAttribute("size")).toBe("hero");
    const image = root(dialog).querySelector<BnSpeciesImage>(".plate bn-species-image");
    expect(image?.path).toContain("Corvus%20brachyrhynchos");
    expect(image?.alt).toBe("Photo of American Crow");
    expect(root(dialog).querySelector("bn-photo-credit")?.credit?.author).toBe("Demo Photographer");
  });

  it("shows today's, this week's and all-time counts and the first-heard date", async () => {
    const hass = makeHass();
    const dialog = await open("Corvus brachyrhynchos", hass);
    const tiles = [...root(dialog).querySelectorAll<BnStatTile>(".counts bn-stat-tile")];
    expect(tiles.map((t) => [t.label, t.value])).toEqual([
      ["Today", 48],
      ["This week", 552],
      ["All time", 20478],
    ]);
    expect(root(dialog).querySelector(".first")?.textContent).toMatch(/First heard \w{3} \d+, \d{4}/);
    const periods = sent(hass, "birdnet_go/species").map((m) => m.period);
    expect(periods.sort()).toEqual(["all", "week"]);
    expect(sent(hass, "birdnet_go/species")[0]).toMatchObject({ entry_id: DEMO_ENTRY_ID });
  });

  it("shows today by hour with sun markers, and the last 30 days for this species", async () => {
    const hass = makeHass();
    const dialog = await open("Corvus brachyrhynchos", hass);
    const ribbon = root(dialog).querySelector<BnDayRibbon>(".today bn-day-ribbon");
    expect(ribbon?.interactive).toBe(true);
    expect(ribbon?.hourLabels).toBe(true);
    expect(ribbon?.sun?.sunrise).toBe(420);
    expect(ribbon?.counts?.[7]).toBe(22);
    expect(sent(hass, "birdnet_go/activity/range")[0]).toMatchObject({
      days: RANGE_DAYS,
      species: "Corvus brachyrhynchos",
    });
    const cols = root(dialog).querySelectorAll(".columns .col");
    expect(cols).toHaveLength(RANGE_DAYS);
    expect(cols[RANGE_DAYS - 1]?.getAttribute("aria-label")).toMatch(/: 48 detections$/);
    expect(cols[RANGE_DAYS - 1]?.getAttribute("tabindex")).toBe("0");
    expect(root(dialog).querySelectorAll(".range table tbody tr")).toHaveLength(RANGE_DAYS);
    // Arrow keys move between days.
    const group = root(dialog).querySelector(".columns") as HTMLElement;
    group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await dialog.updateComplete;
    expect(cols[RANGE_DAYS - 2]?.getAttribute("tabindex")).toBe("0");
  });

  it("says when the species was not heard today", async () => {
    const dialog = await open("Corvus corax");
    expect(root(dialog).querySelector(".today .note")?.textContent).toBe("Not heard today.");
    expect(root(dialog).querySelector("bn-species-name")?.species?.common_name).toBe("Common Raven");
    const tiles = [...root(dialog).querySelectorAll<BnStatTile>(".counts bn-stat-tile")];
    expect(tiles.map((t) => t.value)).toEqual([0, 40, 4004]);
  });

  it("lists recent recordings, plays one in place and loads more", async () => {
    const hass = makeHass();
    const dialog = await open("Corvus brachyrhynchos", hass);
    expect(sent(hass, "birdnet_go/detections")[0]).toMatchObject({
      species: "Corvus brachyrhynchos",
      limit: RECORDINGS_PAGE,
      offset: 0,
    });
    const recs = () => [...root(dialog).querySelectorAll<HTMLButtonElement>("button.rec")];
    expect(recs()).toHaveLength(RECORDINGS_PAGE);
    expect(recs()[0]?.textContent).toMatch(/\d+:\d\d [AP]M today/);
    expect(root(dialog).querySelector("bn-spectrogram-player")).toBeNull();

    recs()[0]?.click();
    await dialog.updateComplete;
    const player = root(dialog).querySelector<BnSpectrogramPlayer>("bn-spectrogram-player");
    expect(player).not.toBeNull();
    expect(player?.audio).toMatch(/\/media\/audio\/\d+$/);
    expect(recs()[0]?.getAttribute("aria-expanded")).toBe("true");
    // Pressing it again collapses the player.
    recs()[0]?.click();
    await dialog.updateComplete;
    expect(root(dialog).querySelector("bn-spectrogram-player")).toBeNull();

    root(dialog).querySelector<HTMLButtonElement>(".actions .more")?.click();
    await wait();
    await dialog.updateComplete;
    expect(recs()).toHaveLength(RECORDINGS_PAGE * 2);
    expect(sent(hass, "birdnet_go/detections").at(-1)).toMatchObject({ offset: RECORDINGS_PAGE });
  });

  it("links to eBird in a new tab", async () => {
    const dialog = await open();
    const link = root(dialog).querySelector<HTMLAnchorElement>("a.ebird");
    expect(link?.getAttribute("href")).toBe("https://ebird.org/species/amecro");
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toBe("noopener noreferrer");
  });

  it("fails one part at a time without blanking the dialog", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const hass = makeHass({}, failing("birdnet_go/activity/range"));
    const dialog = await open("Corvus brachyrhynchos", hass);
    const errors = root(dialog).querySelectorAll(".part-error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.textContent).toContain("Could not load this part.");
    expect(root(dialog).querySelectorAll("button.rec")).toHaveLength(RECORDINGS_PAGE);
    expect(root(dialog).querySelector(".today bn-day-ribbon")).not.toBeNull();

    const recordingsDown = await open("Corvus brachyrhynchos", makeHass({}, failing("birdnet_go/detections")));
    expect(root(recordingsDown).querySelectorAll(".part-error")).toHaveLength(1);
    expect(root(recordingsDown).querySelectorAll(".columns .col")).toHaveLength(RANGE_DAYS);
  });

  it("closes with the close button and removes itself", async () => {
    const dialog = await open();
    const closed = vi.fn();
    dialog.addEventListener("dialog-closed", closed);
    root(dialog).querySelector<HTMLButtonElement>(".close")?.click();
    await wait(0);
    expect(closed).toHaveBeenCalledOnce();
    expect(closed.mock.calls[0]?.[0].detail).toEqual({ dialog: "birdnet-go-species-dialog" });
    expect(document.querySelector("birdnet-go-species-dialog")).toBeNull();
  });

  it("goes through Home Assistant's dialog manager inside Home Assistant", async () => {
    document.body.append(document.createElement("home-assistant"));
    const opener = document.createElement("div") as HTMLDivElement & { hass?: HomeAssistant };
    opener.hass = makeHass();
    document.body.append(opener);
    const listener = vi.fn();
    window.addEventListener("show-dialog", listener);
    showSpeciesDialog(opener, { entryId: undefined, scientificName: "Haemorhous mexicanus" });
    window.removeEventListener("show-dialog", listener);
    opener.remove();
    expect(listener).toHaveBeenCalledOnce();
    const detail = listener.mock.calls[0]?.[0].detail;
    expect(detail.dialogTag).toBe("birdnet-go-species-dialog");
    expect(detail.dialogParams.scientificName).toBe("Haemorhous mexicanus");
    expect(detail.dialogParams.hass).toBe(opener.hass);
    expect(document.querySelector("birdnet-go-species-dialog")).toBeNull();
  });
});
