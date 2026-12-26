/**
 * Dashboard and view strategies (architecture.md §16.7).
 *
 * Placeholder from F1, replaced by F7: it builds the documented layout with
 * the cards' default options and no `hide`/`cards` handling yet.
 */
import { fetchEntries } from "../data/commands";
import { localize } from "../localize/localize";
import type { CardKey, EntrySummary, StrategyConfig } from "../types/contract";
import type { HomeAssistant } from "../types/ha";
import { defineElement } from "../util/dom";

type LovelaceConfig = Record<string, unknown>;

async function loadEntries(hass: HomeAssistant): Promise<EntrySummary[]> {
  try {
    return (await fetchEntries(hass)).entries;
  } catch {
    return [];
  }
}

function markdownView(content: string, title?: string): LovelaceConfig {
  return {
    title: title ?? "BirdNET-Go",
    icon: "mdi:bird",
    cards: [{ type: "markdown", content }],
  };
}

const card = (key: CardKey, entryId: string): LovelaceConfig => ({
  type: `custom:birdnet-go-${key}-card`,
  entry_id: entryId,
  grid_options: { columns: 12 },
});

class BirdnetGoViewStrategy extends HTMLElement {
  static async generate(config: StrategyConfig, hass: HomeAssistant): Promise<LovelaceConfig> {
    let entryId = config.entry_id;
    if (!entryId) {
      const entries = await loadEntries(hass);
      if (entries.length === 0) return markdownView(localize(hass, "placeholder.no_entries"));
      if (entries.length > 1) {
        return markdownView(
          localize(hass, "placeholder.choose_entry", {
            entries: entries.map((e) => `${e.title} (\`${e.entry_id}\`)`).join(", "),
          }),
        );
      }
      entryId = (entries[0] as EntrySummary).entry_id;
    }
    const heading = (key: string) => ({ type: "heading", heading: localize(hass, key) });
    return {
      type: "sections",
      max_columns: 3,
      sections: [
        { type: "grid", cards: [heading("placeholder.section_now"), card("detection", entryId), card("stats", entryId)] },
        { type: "grid", cards: [heading("placeholder.section_today"), card("species", entryId), card("activity", entryId)] },
        { type: "grid", cards: [heading("placeholder.section_station"), card("sources", entryId), card("server", entryId)] },
      ],
    };
  }
}

class BirdnetGoDashboardStrategy extends HTMLElement {
  static async generate(config: StrategyConfig, hass: HomeAssistant): Promise<LovelaceConfig> {
    const entries = await loadEntries(hass);
    const chosen = config.entry_id ? entries.filter((e) => e.entry_id === config.entry_id) : entries;
    if (chosen.length === 0) {
      return { title: "BirdNET-Go", views: [markdownView(localize(hass, "placeholder.no_entries"))] };
    }
    return {
      title: "BirdNET-Go",
      views: chosen.map((entry) => ({
        title: config.title ?? entry.title,
        icon: config.icon ?? "mdi:bird",
        path: entry.entry_id.toLowerCase(),
        strategy: { type: "custom:birdnet-go", entry_id: entry.entry_id },
      })),
    };
  }
}

defineElement("ll-strategy-view-birdnet-go", BirdnetGoViewStrategy);
defineElement("ll-strategy-dashboard-birdnet-go", BirdnetGoDashboardStrategy);
