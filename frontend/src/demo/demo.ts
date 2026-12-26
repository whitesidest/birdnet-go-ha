/**
 * The demo page (index.html): every card against the mocked hass, with a
 * theme switch, a width control and a state switch (§15.7).
 *
 * The controls mirror to the URL (`?theme=dark&state=offline&width=360`), so
 * the screenshot pipeline (F8) can open a state directly.
 */
import "../index";
import type { HomeAssistant, LovelaceCard } from "../types/ha";
import { defineHaStubs } from "./ha-stubs";
import { mountGallery } from "./gallery";
import { mountDashboard, withEntries } from "./dashboard";
import { createMockHass, DEMO_SCENARIOS, type DemoScenario } from "./mock-hass";
import { THEMES } from "./themes";

defineHaStubs();

export const DEMO_CARDS = ["detection", "stats", "species", "activity", "sources", "server"] as const;

interface DemoSettings {
  /**
   * `cards`: every card. `components`: the shared component gallery.
   * `dashboard`: the dashboard strategy's output as a full page.
   */
  view: "cards" | "components" | "dashboard";
  theme: "light" | "dark";
  state: DemoScenario;
  width: number;
}

function readSettings(): DemoSettings {
  const params = new URLSearchParams(location.search);
  const state = params.get("state") as DemoScenario | null;
  const width = Number(params.get("width"));
  return {
    view: params.get("view") === "components" || params.get("view") === "dashboard"
      ? (params.get("view") as DemoSettings["view"])
      : "cards",
    theme: params.get("theme") === "dark" ? "dark" : "light",
    state: state && DEMO_SCENARIOS.includes(state) ? state : "ready",
    width: Number.isFinite(width) && width >= 240 ? Math.min(width, 1200) : 420,
  };
}

function writeSettings(settings: DemoSettings): void {
  const params = new URLSearchParams({
    ...(settings.view !== "cards" ? { view: settings.view } : {}),
    ...(entriesParam() !== null ? { entries: String(entriesParam()) } : {}),
    theme: settings.theme,
    state: settings.state,
    width: String(settings.width),
  });
  history.replaceState(null, "", `?${params.toString()}`);
}

/** `?entries=0|1|2`: how many servers the dashboard view finds. */
function entriesParam(): number | null {
  const value = new URLSearchParams(location.search).get("entries");
  return value === null ? null : Math.max(0, Math.min(2, Number(value) || 0));
}

let settings = readSettings();
let hass: HomeAssistant | undefined;

function applyTheme(): void {
  for (const [name, value] of Object.entries(THEMES[settings.theme])) {
    document.documentElement.style.setProperty(name, value);
  }
  document.documentElement.dataset.theme = settings.theme;
}

function mountCards(): void {
  const grid = document.querySelector<HTMLElement>("#cards");
  if (!grid) return;
  grid.style.setProperty("--demo-card-width", `${settings.width}px`);
  grid.replaceChildren();
  // A new mock connection per state, so every store starts fresh.
  hass = createMockHass({ scenario: settings.state, dark: settings.theme === "dark" });
  grid.classList.toggle("gallery", settings.view === "components");
  grid.classList.toggle("dashboard", settings.view === "dashboard");
  if (settings.view === "dashboard") {
    const count = entriesParam() ?? 1;
    void mountDashboard(grid, withEntries(hass, count, settings.state === "guest"));
    return;
  }
  if (settings.view === "components") {
    const gallery = document.createElement("div");
    gallery.className = "cell";
    grid.append(gallery);
    mountGallery(gallery, hass);
    return;
  }
  for (const key of DEMO_CARDS) {
    const tag = `birdnet-go-${key}-card`;
    const card = document.createElement(tag) as LovelaceCard;
    card.setConfig({ type: `custom:${tag}` });
    card.hass = hass;
    const cell = document.createElement("div");
    cell.className = "cell";
    const label = document.createElement("div");
    label.className = "label";
    label.textContent = tag;
    cell.append(label, card);
    grid.append(cell);
  }
}

function bindControls(): void {
  const view = document.querySelector<HTMLSelectElement>("#view");
  if (view) {
    view.value = settings.view;
    view.addEventListener("change", () => {
      settings = { ...settings, view: view.value as DemoSettings["view"] };
      writeSettings(settings);
      mountCards();
    });
  }
  const theme = document.querySelector<HTMLSelectElement>("#theme");
  const state = document.querySelector<HTMLSelectElement>("#state");
  const width = document.querySelector<HTMLInputElement>("#width");
  const widthValue = document.querySelector<HTMLOutputElement>("#width-value");
  if (!theme || !state || !width || !widthValue) return;

  for (const scenario of DEMO_SCENARIOS) state.add(new Option(scenario, scenario));
  theme.value = settings.theme;
  state.value = settings.state;
  width.value = String(settings.width);
  widthValue.value = `${settings.width} px`;

  theme.addEventListener("change", () => {
    settings = { ...settings, theme: theme.value as DemoSettings["theme"] };
    writeSettings(settings);
    applyTheme();
  });
  state.addEventListener("change", () => {
    settings = { ...settings, state: state.value as DemoScenario };
    writeSettings(settings);
    mountCards();
  });
  width.addEventListener("input", () => {
    settings = { ...settings, width: Number(width.value) };
    widthValue.value = `${settings.width} px`;
    writeSettings(settings);
    document.querySelector<HTMLElement>("#cards")?.style.setProperty("--demo-card-width", `${settings.width}px`);
  });
}

applyTheme();
bindControls();
mountCards();
