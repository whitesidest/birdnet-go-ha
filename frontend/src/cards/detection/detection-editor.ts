/**
 * The detection card's visual editor (architecture.md §15.5, §16.1): the
 * shared fields plus source, spectrogram, playback and the number of earlier
 * detections. The source list comes from the server's live state.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import { getStore } from "../../data/store";
import { localize } from "../../localize/localize";
import type { DetectionCardConfig, SourceState } from "../../types/contract";
import type { HaFormSchema } from "../../types/ha";
import { defineElement } from "../../util/dom";
import { BirdnetGoBaseEditor } from "../base-editor";
import { DETECTION_DEFAULTS, RECENT_COUNT_MAX } from "./detection-card";

export class BirdnetGoDetectionCardEditor extends BirdnetGoBaseEditor<DetectionCardConfig> {
  protected readonly cardKey = "detection";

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

  protected override defaults(): Partial<DetectionCardConfig> {
    return { ...DETECTION_DEFAULTS };
  }

  protected override cardSchema(config: DetectionCardConfig): HaFormSchema[] {
    const options = this.sources.map((s) => ({ value: s.key, label: s.name }));
    // Keep a configured source selectable even when the server no longer lists it.
    if (config.source && !options.some((o) => o.value === config.source)) {
      options.push({ value: config.source, label: config.source });
    }
    return [
      {
        name: "source",
        selector: { select: { mode: "dropdown", options } },
        disabled: this.guest,
      },
      {
        type: "grid",
        name: "",
        schema: [
          { name: "show_spectrogram", selector: { boolean: {} } },
          { name: "show_audio", selector: { boolean: {} } },
        ],
      },
      {
        name: "recent_count",
        selector: { number: { min: 0, max: RECENT_COUNT_MAX, step: 1, mode: "slider" } },
      },
    ];
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has("hass") || changed.has("config")) this.syncStore();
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
      <p class="hint">${localize(this.hass, "card.detection.editor.source_guest")}</p>`;
  }
}

defineElement("birdnet-go-detection-card-editor", BirdnetGoDetectionCardEditor);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-detection-card-editor": BirdnetGoDetectionCardEditor;
  }
}
