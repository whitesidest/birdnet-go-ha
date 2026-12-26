/**
 * The species card's visual editor (architecture.md §15.5, §16.2): the
 * shared fields plus every species card option.
 */
import { localize } from "../../localize/localize";
import type { SpeciesCardConfig } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { PERIODS, ROWS_MAX, SPECIES_DEFAULTS } from "./species-card";
import { SORTS } from "./sort";

export class BirdnetGoSpeciesCardEditor extends BirdnetGoBaseEditor<SpeciesCardConfig> {
  protected readonly cardKey = "species";

  protected override defaults(): Partial<SpeciesCardConfig> {
    return { ...SPECIES_DEFAULTS };
  }

  protected override cardSchema(): HaFormSchema[] {
    const t = (key: string) => localize(this.hass, key);
    return [
      {
        type: "grid",
        name: "",
        schema: [
          {
            name: "period",
            selector: {
              select: {
                mode: "dropdown",
                options: PERIODS.map((p) => ({ value: p, label: t(`card.species.editor.period_${p}`) })),
              },
            },
          },
          {
            name: "sort",
            selector: {
              select: {
                mode: "dropdown",
                options: SORTS.map((s) => ({ value: s, label: t(`card.species.sort_${s}`) })),
              },
            },
          },
        ],
      },
      { name: "show_period_toggle", selector: { boolean: {} } },
      { name: "rows", selector: { number: { min: 0, max: ROWS_MAX, step: 1, mode: "slider" } } },
      {
        type: "grid",
        name: "",
        schema: [
          { name: "show_images", selector: { boolean: {} } },
          { name: "show_heat_strip", selector: { boolean: {} } },
        ],
      },
    ];
  }
}

defineElement("birdnet-go-species-card-editor", BirdnetGoSpeciesCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-species-card-editor": BirdnetGoSpeciesCardEditor;
  }
}
