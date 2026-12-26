/** The stats card's visual editor (architecture.md §15.5, §16.5). */
import type { StatsCardConfig } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { localize } from "../../localize/localize";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { STATS_DEFAULTS, STAT_KEYS } from "./stats-card";

export class BirdnetGoStatsCardEditor extends BirdnetGoBaseEditor<StatsCardConfig> {
  protected readonly cardKey = "stats";

  protected override defaults(): Partial<StatsCardConfig> {
    return { ...STATS_DEFAULTS };
  }

  protected override cardSchema(): HaFormSchema[] {
    const options = STAT_KEYS.map((key) => ({
      value: key,
      label: localize(this.hass, `card.stats.${key}`),
    }));
    return [
      {
        name: "stats",
        selector: { select: { multiple: true, reorder: true, mode: "dropdown", options } },
      },
      { name: "show_trend", selector: { boolean: {} } },
    ];
  }
}

defineElement("birdnet-go-stats-card-editor", BirdnetGoStatsCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-stats-card-editor": BirdnetGoStatsCardEditor;
  }
}
