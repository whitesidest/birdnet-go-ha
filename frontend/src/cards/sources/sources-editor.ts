/**
 * The sources card's visual editor (architecture.md §15.5, §16.3): the
 * shared fields plus which sources in which order, the compact layout, the
 * level meters and the "Hearing now" line. The source list comes from the
 * server's live state.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import { getStore } from "../../data/store";
import { localize } from "../../localize/localize";
import type { SourcesCardConfig, SourceState } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { SOURCES_DEFAULTS } from "./sources-card";

export class BirdnetGoSourcesCardEditor extends BirdnetGoBaseEditor<SourcesCardConfig> {
  protected readonly cardKey = "sources";

  static override styles = [
    ...BirdnetGoBaseEditor.styles,
    css`
      .hint {
        margin: 16px 0 0;
        color: var(--secondary-text-color);
        font-size: 14px;
        line-height: 20px;
      }
    `,
  ];

  @state() private sources: SourceState[] = [];

  @state() private guest = false;

  private unsubscribe?: () => void;
  private subscribedKey?: string;

  protected override defaults(): Partial<SourcesCardConfig> {
    // An empty selection means "all", and is left out of the saved config.
    return { sources: [], ...SOURCES_DEFAULTS };
  }

  protected override cardSchema(config: SourcesCardConfig): HaFormSchema[] {
    const options = this.sources.map((s) => ({ value: s.key, label: s.name }));
    // Keep configured sources selectable even when the server no longer lists them.
    for (const key of Array.isArray(config.sources) ? config.sources : []) {
      if (!options.some((o) => o.value === key)) options.push({ value: key, label: key });
    }
    return [
      {
        name: "sources",
        selector: { select: { multiple: true, reorder: true, mode: "dropdown", options } },
        disabled: this.guest,
      },
      {
        type: "grid",
        name: "",
        schema: [
          { name: "compact", selector: { boolean: {} } },
          { name: "show_levels", selector: { boolean: {} } },
          { name: "show_pending", selector: { boolean: {} } },
        ],
      },
    ];
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has("hass") || changed.has("config")) this.syncStore();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncStore();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.subscribedKey = undefined;
  }

  /** Read the sources and the access mode from the server's live state. */
  private syncStore(): void {
    if (!this.hass || !this.config || !this.isConnected) return;
    const entryId = this.config.entry_id || undefined;
    const key = entryId ?? "";
    if (this.unsubscribe && key === this.subscribedKey) return;
    this.unsubscribe?.();
    this.subscribedKey = key;
    this.unsubscribe = getStore(this.hass, entryId).subscribe((s) => {
      const snapshot = s.snapshot;
      if (!snapshot) return;
      this.sources = snapshot.sources;
      this.guest = snapshot.entry.access_mode === "guest";
    });
  }

  protected override render(): TemplateResult | typeof nothing {
    const form = super.render();
    if (form === nothing || !this.guest) return form;
    return html`${form}
      <p class="hint">${localize(this.hass, "card.sources.editor.sources_guest")}</p>`;
  }
}

defineElement("birdnet-go-sources-card-editor", BirdnetGoSourcesCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-sources-card-editor": BirdnetGoSourcesCardEditor;
  }
}
