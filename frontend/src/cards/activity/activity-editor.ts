/**
 * The activity card's visual editor (architecture.md §15.5, §16.4): the
 * shared fields plus the first view, the view toggle, species rows, days in
 * the week view and the sun markers.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { localize } from "../../localize/localize";
import type { ActivityCardConfig } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { ACTIVITY_DEFAULTS, DAY_OPTIONS, ROWS_MAX } from "./activity-card";

export class BirdnetGoActivityCardEditor extends BirdnetGoBaseEditor<ActivityCardConfig> {
  protected readonly cardKey = "activity";

  /**
   * `ha-form` select values are strings, while `days` is a number in the
   * config: the form sees `"7"`, the saved config gets `7`.
   */
  protected override defaults(): Partial<ActivityCardConfig> {
    return { ...ACTIVITY_DEFAULTS, days: String(ACTIVITY_DEFAULTS.days) as unknown as 7 };
  }

  protected override cardSchema(): HaFormSchema[] {
    const t = (key: string) => localize(this.hass, `card.activity.editor.${key}`);
    return [
      {
        name: "view",
        selector: {
          select: {
            mode: "list",
            options: [
              { value: "day", label: t("view_day") },
              { value: "week", label: t("view_week") },
            ],
          },
        },
      },
      {
        type: "grid",
        name: "",
        schema: [
          { name: "show_view_toggle", selector: { boolean: {} } },
          { name: "show_sun", selector: { boolean: {} } },
        ],
      },
      { name: "rows", selector: { number: { min: 0, max: ROWS_MAX, step: 1, mode: "slider" } } },
      {
        name: "days",
        selector: {
          select: {
            mode: "dropdown",
            options: DAY_OPTIONS.map((d) => ({ value: String(d), label: t(`days_${d}`) })),
          },
        },
      },
    ];
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const days = this.config?.days;
    if (changed.has("config") && this.config && typeof days === "number") {
      this.config = { ...this.config, days: String(days) as unknown as 7 };
    }
  }

  /** Runs before the base editor's handler: turn `days` back into a number. */
  private readonly toNumbers = {
    handleEvent: (ev: Event): void => {
      const value = (ev as CustomEvent<{ value?: Record<string, unknown> }>).detail?.value;
      if (!value || value.days === undefined) return;
      const days = Number(value.days);
      if (days === ACTIVITY_DEFAULTS.days) delete value.days;
      else value.days = days;
    },
    capture: true,
  };

  protected override render(): TemplateResult | typeof nothing {
    const form = super.render();
    if (form === nothing || !this.config) return form;
    return html`<div @value-changed=${this.toNumbers}>${form}</div>`;
  }
}

defineElement("birdnet-go-activity-card-editor", BirdnetGoActivityCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-activity-card-editor": BirdnetGoActivityCardEditor;
  }
}
