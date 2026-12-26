/**
 * `BirdnetGoBaseEditor`: a schema-driven card editor (architecture.md §15.5).
 *
 * An editor renders one `ha-form` from Home Assistant selectors and fires
 * `config-changed`. The base adds the shared fields: the server select
 * (filled from `birdnet_go/entries`, shown only when more than one entry
 * exists) and the title. A card editor supplies `cardKey`, `defaults()` and
 * `cardSchema()`:
 *
 *   class SpeciesEditor extends BirdnetGoBaseEditor<SpeciesCardConfig> {
 *     protected readonly cardKey = "species";
 *     protected override defaults() { return { rows: 8, show_images: true }; }
 *     protected override cardSchema() {
 *       return [{ name: "rows", selector: { number: { min: 0, max: 50, mode: "box" } } }];
 *     }
 *   }
 *
 * Labels come from `card.<key>.editor.<field>`, then `editor.<field>`;
 * helpers from the same keys with `_helper`. Values equal to the default are
 * left out of the saved config.
 *
 * Editors are loaded lazily: a card's `getConfigElement()` imports its editor
 * module dynamically, so this file is not part of the entry chunk.
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { fetchEntries } from "../data/commands";
import { localize, hasKey } from "../localize/localize";
import { tokens } from "../styles/tokens";
import type { BaseCardConfig, CardKey, EntrySummary } from "../types/contract";
import type { HaFormSchema, HomeAssistant, LovelaceCardEditor } from "../types/ha";
import { defineElement, fireEvent } from "../util/dom";

/** Make sure Home Assistant has loaded `ha-form` (it is lazy-loaded). */
export async function loadHaForm(): Promise<void> {
  if (customElements.get("ha-form")) return;
  try {
    const helpers = await window.loadCardHelpers?.();
    const card = helpers?.createCardElement({ type: "entities", entities: [] });
    const ctor = card?.constructor as { getConfigElement?: () => Promise<unknown> } | undefined;
    await ctor?.getConfigElement?.();
  } catch {
    // Outside Home Assistant (tests, demo page): render without ha-form.
  }
}

function isEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export abstract class BirdnetGoBaseEditor<C extends BaseCardConfig = BaseCardConfig>
  extends LitElement
  implements LovelaceCardEditor
{
  static override styles = [
    tokens,
    css`
      :host {
        display: block;
      }
      .note {
        margin: 0 0 16px;
        color: var(--secondary-text-color);
      }
    `,
  ];

  @property({ attribute: false }) hass?: HomeAssistant;

  @state() protected config?: C;

  @state() protected entries: EntrySummary[] = [];

  @state() private formReady = Boolean(customElements.get("ha-form"));

  protected abstract readonly cardKey: CardKey;

  private entriesRequested = false;

  /** Default values of the card's options, shown in the form. */
  protected defaults(): Partial<C> {
    return {};
  }

  /** The card's own fields, after the shared ones. */
  protected cardSchema(_config: C, _entries: EntrySummary[]): HaFormSchema[] {
    return [];
  }

  setConfig(config: unknown): void {
    this.config = config as C;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.formReady) {
      void loadHaForm().then(() => {
        this.formReady = Boolean(customElements.get("ha-form"));
      });
    }
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has("hass") && this.hass && !this.entriesRequested) {
      this.entriesRequested = true;
      fetchEntries(this.hass).then(
        (res) => {
          this.entries = res.entries;
        },
        () => {
          this.entries = [];
        },
      );
    }
  }

  /** Shared fields plus the card's own. */
  protected schema(config: C): HaFormSchema[] {
    const shared: HaFormSchema[] = [];
    if (this.entries.length > 1 || (config.entry_id && this.entries.length > 0)) {
      shared.push({
        name: "entry_id",
        selector: {
          select: {
            mode: "dropdown",
            options: this.entries.map((e) => ({ value: e.entry_id, label: e.title })),
          },
        },
      });
    }
    shared.push({ name: "title", selector: { text: {} } });
    return [...shared, ...this.cardSchema(config, this.entries)];
  }

  protected computeLabel = (field: { name: string }): string => {
    const own = `card.${this.cardKey}.editor.${field.name}`;
    if (hasKey(own)) return localize(this.hass, own);
    const shared = `editor.${field.name}`;
    return hasKey(shared) ? localize(this.hass, shared) : field.name;
  };

  protected computeHelper = (field: { name: string }): string | undefined => {
    const own = `card.${this.cardKey}.editor.${field.name}_helper`;
    if (hasKey(own)) return localize(this.hass, own);
    const shared = `editor.${field.name}_helper`;
    return hasKey(shared) ? localize(this.hass, shared) : undefined;
  };

  protected override render(): TemplateResult | typeof nothing {
    if (!this.config) return nothing;
    const data = { ...this.defaults(), ...this.config };
    if (!this.formReady || !this.hass) {
      return html`<p class="note">${localize(this.hass, "state.loading")}</p>`;
    }
    return html`
      ${this.entries.length === 0
        ? html`<p class="note">${localize(this.hass, "editor.no_entries")}</p>`
        : nothing}
      <ha-form
        .hass=${this.hass}
        .data=${data}
        .schema=${this.schema(this.config)}
        .computeLabel=${this.computeLabel}
        .computeHelper=${this.computeHelper}
        @value-changed=${this.onValueChanged}
      ></ha-form>
    `;
  }

  private readonly onValueChanged = (ev: CustomEvent<{ value: Record<string, unknown> }>): void => {
    ev.stopPropagation();
    if (!this.config) return;
    const defaults = this.defaults() as Record<string, unknown>;
    const next = Object.fromEntries(
      Object.entries(ev.detail.value).filter(([key, value]) => {
        const emptyText = (key === "title" || key === "entry_id") && (value === "" || value == null);
        const isDefault = key in defaults && isEqual(value, defaults[key]);
        return value !== undefined && !emptyText && !isDefault;
      }),
    );
    next.type = this.config.type;
    this.config = next as unknown as C;
    fireEvent(this, "config-changed", { config: next });
  };
}

/**
 * Define (once) and create a generic editor for a card that has no editor of
 * its own yet: the shared fields plus `schema`. Used by placeholder cards.
 */
export function createSchemaEditor(
  tag: string,
  cardKey: CardKey,
  schema: HaFormSchema[] = [],
  defaults: Record<string, unknown> = {},
): LovelaceCardEditor {
  defineElement(
    tag,
    class extends BirdnetGoBaseEditor {
      protected readonly cardKey = cardKey;
      protected override defaults() {
        return defaults as Partial<BaseCardConfig>;
      }
      protected override cardSchema() {
        return schema;
      }
    },
  );
  return document.createElement(tag) as LovelaceCardEditor;
}
