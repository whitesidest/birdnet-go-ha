/**
 * What the dashboard and view strategies return (architecture.md §16.7), as
 * pure functions of the entry list and the strategy config, so they can be
 * tested without Home Assistant.
 *
 *   Section 1 "Now":     detection, stats
 *   Section 2 "Today":   species, activity
 *   Section 3 "Station": sources, server
 *
 * Each section is one column of a sections view (`max_columns: 3`), so a
 * desktop shows the three side by side and a phone stacks them in order.
 */
import type { CardKey, EntryId, EntrySummary, StrategyConfig } from "../types/contract";

export type LovelaceConfig = Record<string, unknown>;

/** `localize` with the strategy's `hass` already bound. */
export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export const STRATEGY_TYPE = "custom:birdnet-go";
export const DEFAULT_ICON = "mdi:bird";
export const DOMAIN = "birdnet_go";
/** Opens "Add integration" for BirdNET-Go on the user's own instance. */
export const ADD_INTEGRATION_URL = `https://my.home-assistant.io/redirect/config_flow_start/?domain=${DOMAIN}`;

export const CARD_KEYS: readonly CardKey[] = ["detection", "stats", "species", "activity", "sources", "server"];

export interface SectionLayout {
  key: "now" | "today" | "station";
  icon: string;
  cards: readonly CardKey[];
}

export const SECTIONS: readonly SectionLayout[] = [
  { key: "now", icon: "mdi:bird", cards: ["detection", "stats"] },
  { key: "today", icon: "mdi:calendar-today", cards: ["species", "activity"] },
  { key: "station", icon: "mdi:access-point", cards: ["sources", "server"] },
];

/** `hide` as a set of known card keys; anything else is ignored. */
function hiddenCards(config: Partial<StrategyConfig>): Set<CardKey> {
  const hide = Array.isArray(config.hide) ? config.hide : [];
  return new Set(hide.filter((key): key is CardKey => CARD_KEYS.includes(key)));
}

/** One card's config: its options from `cards:`, then type and entry id. */
export function cardConfig(key: CardKey, entryId: EntryId, config: Partial<StrategyConfig>): LovelaceConfig {
  const overrides = config.cards?.[key];
  const options = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
  return { ...options, type: `custom:birdnet-go-${key}-card`, entry_id: entryId };
}

/**
 * The entry a view shows: the one named by `entry_id`, else the first loaded
 * one, else the first one. `undefined` when there is none (or `entry_id`
 * names an entry that does not exist).
 */
export function pickEntry(entries: EntrySummary[], entryId?: EntryId): EntrySummary | undefined {
  if (entryId) return entries.find((e) => e.entry_id === entryId);
  return entries.find((e) => e.loaded) ?? entries[0];
}

/** The sections view of one server. */
export function buildView(
  entry: Pick<EntrySummary, "entry_id" | "title" | "access_mode">,
  config: Partial<StrategyConfig>,
  t: Translate,
): LovelaceConfig {
  const hidden = hiddenCards(config);
  // Sources are unknown in guest mode (§6.3): the card would only say so.
  if (entry.access_mode === "guest") hidden.add("sources");

  const sections = SECTIONS.flatMap((section) => {
    const cards = section.cards.filter((key) => !hidden.has(key));
    if (cards.length === 0) return [];
    return [
      {
        type: "grid",
        cards: [
          {
            type: "heading",
            heading: t(`strategy.section.${section.key}`),
            heading_style: "title",
            icon: section.icon,
          },
          ...cards.map((key) => cardConfig(key, entry.entry_id, config)),
        ],
      },
    ];
  });

  return {
    type: "sections",
    max_columns: 3,
    title: config.title ?? entry.title,
    icon: config.icon ?? DEFAULT_ICON,
    sections: sections.length > 0 ? sections : [messageSection(t("strategy.all_hidden"))],
  };
}

/** A section holding one markdown card. */
function messageSection(content: string): LovelaceConfig {
  return { type: "grid", cards: [{ type: "markdown", content }] };
}

/** A sections view holding one explanatory markdown card. */
export function messageView(content: string, config: Partial<StrategyConfig>, t: Translate): LovelaceConfig {
  return {
    type: "sections",
    max_columns: 1,
    title: config.title ?? t("strategy.title"),
    icon: config.icon ?? DEFAULT_ICON,
    sections: [messageSection(content)],
  };
}

/** No BirdNET-Go entry exists, or the integration is not loaded at all. */
export function noEntriesMessage(t: Translate): string {
  return [
    `## ${t("strategy.no_entries.title")}`,
    t("strategy.no_entries.body"),
    `[${t("strategy.no_entries.action")}](${ADD_INTEGRATION_URL})`,
    t("strategy.no_entries.manual"),
  ].join("\n\n");
}

/** `entry_id` names no configured server. */
export function unknownEntryMessage(entryId: EntryId, entries: EntrySummary[], t: Translate): string {
  const lines = [`## ${t("strategy.unknown_entry.title")}`, t("strategy.unknown_entry.body", { entry_id: entryId })];
  if (entries.length > 0) {
    lines.push(t("strategy.unknown_entry.choose"), entryList(entries));
  }
  return lines.join("\n\n");
}

/** `birdnet_go/entries` failed for another reason than "not set up". */
export function errorMessage(message: string, t: Translate): string {
  return [`## ${t("strategy.error.title")}`, t("strategy.error.body", { message })].join("\n\n");
}

function entryList(entries: EntrySummary[]): string {
  return entries.map((e) => `- **${escapeMarkdown(e.title)}**: \`${e.entry_id}\``).join("\n");
}

function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]<>#|])/g, "\\$1");
}

/** A URL path segment from a title: lower case, dashes, ASCII only. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The dashboard: one view per entry (or only the one named by `entry_id`),
 * each a view strategy, so the views follow the entry list on every load.
 * With several servers each gets its own tab.
 */
export function buildDashboard(
  entries: EntrySummary[],
  config: Partial<StrategyConfig>,
  t: Translate,
): LovelaceConfig {
  const title = t("strategy.title");
  if (config.entry_id && !entries.some((e) => e.entry_id === config.entry_id)) {
    return { title, views: [messageView(unknownEntryMessage(config.entry_id, entries, t), config, t)] };
  }
  const chosen = config.entry_id ? entries.filter((e) => e.entry_id === config.entry_id) : entries;
  if (chosen.length === 0) {
    return { title, views: [{ ...messageView(noEntriesMessage(t), config, t), path: "birdnet-go" }] };
  }
  const used = new Set<string>();
  const views = chosen.map((entry) => {
    let path = slugify(entry.title) || slugify(entry.entry_id) || "birdnet-go";
    for (let n = 2; used.has(path); n++) path = `${slugify(entry.title) || "birdnet-go"}-${n}`;
    used.add(path);
    const strategy: LovelaceConfig = { type: STRATEGY_TYPE, entry_id: entry.entry_id };
    if (config.hide) strategy.hide = config.hide;
    if (config.cards) strategy.cards = config.cards;
    // A single `title` names the one view; with several servers each view
    // keeps its server's title, so the tabs tell them apart.
    const viewTitle = chosen.length === 1 && config.title ? config.title : entry.title;
    if (chosen.length === 1 && config.title) strategy.title = config.title;
    if (config.icon) strategy.icon = config.icon;
    return { title: viewTitle, icon: config.icon ?? DEFAULT_ICON, path, strategy };
  });
  return { title, views };
}
