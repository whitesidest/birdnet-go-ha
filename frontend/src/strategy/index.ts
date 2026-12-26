/**
 * Dashboard and view strategies (architecture.md §16.7).
 *
 *   # A whole dashboard: one view per BirdNET-Go server
 *   strategy:
 *     type: custom:birdnet-go
 *
 *   # One view inside an existing dashboard
 *   views:
 *     - strategy:
 *         type: custom:birdnet-go
 *         entry_id: 01JF0000000000000000000000   # optional: the first server otherwise
 *         hide: [server]
 *         cards:
 *           species: {rows: 12}
 *
 * Home Assistant calls the static `generate` of `ll-strategy-dashboard-<name>`
 * and `ll-strategy-view-<name>` each time the dashboard loads, so the layout
 * follows the configured servers without being saved anywhere.
 */
import { fetchEntries, UNKNOWN_COMMAND, toWsError } from "../data/commands";
import { localize } from "../localize/localize";
import type { EntrySummary, StrategyConfig, WsError } from "../types/contract";
import type { HomeAssistant } from "../types/ha";
import { defineElement } from "../util/dom";
import {
  buildDashboard,
  buildView,
  errorMessage,
  messageView,
  noEntriesMessage,
  pickEntry,
  unknownEntryMessage,
  type LovelaceConfig,
  type Translate,
} from "./layout";

export * from "./layout";

type EntriesResult = { entries: EntrySummary[]; error: null } | { entries: null; error: WsError };

/**
 * The configured servers. Home Assistant answers `unknown_command` when the
 * integration is not loaded at all, which means the same as "none set up".
 */
async function loadEntries(hass: HomeAssistant): Promise<EntriesResult> {
  try {
    return { entries: (await fetchEntries(hass)).entries, error: null };
  } catch (err) {
    const error = toWsError(err);
    return error.code === UNKNOWN_COMMAND ? { entries: [], error: null } : { entries: null, error };
  }
}

const translator =
  (hass: HomeAssistant): Translate =>
  (key, vars) =>
    localize(hass, key, vars);

export async function generateView(config: Partial<StrategyConfig>, hass: HomeAssistant): Promise<LovelaceConfig> {
  const t = translator(hass);
  const result = await loadEntries(hass);
  if (result.error) {
    // The list is unavailable, but a named server can still be shown: its
    // cards report their own state.
    if (config.entry_id) {
      return buildView({ entry_id: config.entry_id, title: t("strategy.title"), access_mode: null }, config, t);
    }
    return messageView(errorMessage(result.error.message, t), config, t);
  }
  const { entries } = result;
  const entry = pickEntry(entries, config.entry_id);
  if (entry) return buildView(entry, config, t);
  if (config.entry_id) return messageView(unknownEntryMessage(config.entry_id, entries, t), config, t);
  return messageView(noEntriesMessage(t), config, t);
}

export async function generateDashboard(
  config: Partial<StrategyConfig>,
  hass: HomeAssistant,
): Promise<LovelaceConfig> {
  const t = translator(hass);
  const result = await loadEntries(hass);
  if (result.error) {
    return { title: t("strategy.title"), views: [messageView(errorMessage(result.error.message, t), config, t)] };
  }
  return buildDashboard(result.entries, config, t);
}

class BirdnetGoViewStrategy extends HTMLElement {
  static generate(config: StrategyConfig, hass: HomeAssistant): Promise<LovelaceConfig> {
    return generateView(config, hass);
  }
}

class BirdnetGoDashboardStrategy extends HTMLElement {
  static generate(config: StrategyConfig, hass: HomeAssistant): Promise<LovelaceConfig> {
    return generateDashboard(config, hass);
  }
}

defineElement("ll-strategy-view-birdnet-go", BirdnetGoViewStrategy);
defineElement("ll-strategy-dashboard-birdnet-go", BirdnetGoDashboardStrategy);
