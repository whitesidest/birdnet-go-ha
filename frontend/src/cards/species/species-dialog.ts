/**
 * `birdnet-go-species-dialog`: one species in detail (architecture.md §18.2).
 *
 * Photo with its credit, counts for today, this week and all time, the
 * first-ever date, today's hours, the last 30 days and recent recordings with
 * playback. Each part loads on its own and fails on its own, without
 * blanking the dialog.
 */
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import "../../components/bn-confidence";
import "../../components/bn-day-ribbon";
import "../../components/bn-photo-credit";
import "../../components/bn-species-image";
import "../../components/bn-species-name";
import "../../components/bn-spectrogram-player";
import "../../components/bn-stat-tile";
import "../../components/bn-tooltip";
import type { BnSpectrogramPlayer } from "../../components/bn-spectrogram-player";
import type { BnTooltip } from "../../components/bn-tooltip";
import { icon, mdiMicrophone, mdiPlay } from "../../components/icons";
import { detectionCount } from "../../components/text";
import { cachedCommand, callCommand } from "../../data/commands";
import { setMediaHass } from "../../data/media";
import { getStore, type StoreState } from "../../data/store";
import { localize, type LocalizeVars } from "../../localize/localize";
import { sharedStyles } from "../../styles/shared";
import { tokens } from "../../styles/tokens";
import type {
  ActivityRangeResponse,
  DailyCount,
  Detection,
  EntryId,
  Species,
  SpeciesPeriod,
  SpeciesStats,
} from "../../types/contract";
import type { HomeAssistant } from "../../types/ha";
import { defineElement, fireEvent } from "../../util/dom";
import { formatCount } from "../../util/format";
import { formatDate, formatIsoDate, formatTime } from "../../util/time";
import type { SpeciesDialogInit } from "./dialog";

export const SPECIES_DIALOG_TAG = "birdnet-go-species-dialog";
export const RECORDINGS_PAGE = 5;
export const RANGE_DAYS = 30;

const mdiClose =
  "M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z";
const mdiOpenInNew =
  "M14,3V5H17.59L7.76,14.83L9.17,16.24L19,6.41V10H21V3M19,19H5V5H12V3H5C3.89,3 3,3.9 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V12H19V19Z";

type PartStatus = "loading" | "ready" | "error";

interface Part<T> {
  status: PartStatus;
  value: T | null;
}

interface Recordings {
  status: PartStatus;
  items: Detection[];
  total: number;
  loadingMore: boolean;
}

const loading = <T>(): Part<T> => ({ status: "loading", value: null });

/** Local `YYYY-MM-DD` of a timestamp. */
function localDate(value: string | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export class BirdnetGoSpeciesDialog extends LitElement {
  static override styles = [
    tokens,
    ...sharedStyles,
    css`
      :host {
        display: contents;
      }
      ha-dialog {
        --mdc-dialog-min-width: min(560px, calc(100vw - 32px));
        --mdc-dialog-max-width: min(560px, calc(100vw - 32px));
        --dialog-content-padding: 0;
        --dialog-surface-margin-top: 40px;
      }
      dialog {
        width: min(560px, calc(100vw - 32px));
        max-height: calc(100vh - 64px);
        padding: 0;
        border: none;
        border-radius: var(--ha-dialog-border-radius, 24px);
        background: var(--bn-surface);
        color: var(--bn-text);
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
        overflow: auto;
        font-family: inherit;
      }
      dialog::backdrop {
        background: var(--mdc-dialog-scrim-color, rgba(0, 0, 0, 0.4));
      }
      @media (max-width: 450px) {
        ha-dialog {
          --mdc-dialog-min-width: 100vw;
          --mdc-dialog-max-width: 100vw;
          --mdc-dialog-min-height: 100%;
          --mdc-dialog-max-height: 100%;
          --vertical-align-dialog: flex-end;
          --ha-dialog-border-radius: 0;
          --mdc-shape-medium: 0;
        }
        dialog {
          width: 100vw;
          max-width: 100vw;
          height: 100%;
          max-height: 100%;
          margin: 0;
          border-radius: 0;
        }
      }

      .body {
        container: bn / inline-size;
        display: flex;
        flex-direction: column;
        gap: 20px;
        padding: 16px 24px 24px;
        color: var(--bn-text);
      }
      .head {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .head bn-species-name,
      .head .fallback-name {
        flex: 1 1 auto;
        min-width: 0;
        padding-top: 8px;
      }
      .close {
        flex: none;
        margin-inline-end: -12px;
        color: var(--bn-text-2);
      }
      .close:hover {
        color: var(--bn-text);
      }
      .plate {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: -8px;
      }
      .plate bn-species-image {
        width: 100%;
        --bn-image-size: 100%;
        --bn-image-ratio: 16 / 9;
      }

      .counts {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
      }
      .first {
        margin: -8px 0 0;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }

      section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      h3 {
        margin: 0;
        font-size: 14px;
        line-height: 20px;
        font-weight: 500;
      }
      .today bn-day-ribbon {
        --bn-ribbon-height: 24px;
      }
      .note {
        margin: 0;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }
      .part-error {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 8px;
        margin: 0;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }
      .sk {
        background: var(--bn-track);
        border-radius: 4px;
      }

      /* ---- Last 30 days: one column per day, one baseline ------------------ */
      .range {
        position: relative;
      }
      .peak-label {
        height: 16px;
        position: relative;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
      }
      .peak-label span {
        position: absolute;
        transform: translateX(-50%);
        white-space: nowrap;
      }
      .columns {
        display: grid;
        grid-template-columns: repeat(var(--days, 30), minmax(0, 1fr));
        gap: 2px;
        align-items: end;
        height: 64px;
        border-bottom: 1px solid var(--bn-rule);
      }
      .col {
        display: flex;
        align-items: flex-end;
        height: 100%;
        outline-offset: 1px;
      }
      .col span {
        display: block;
        width: 100%;
        min-height: 0;
        background: var(--bn-accent);
        border-radius: 2px 2px 0 0;
      }
      .col[data-zero] span {
        display: none;
      }
      .range-axis {
        display: flex;
        justify-content: space-between;
        margin-top: 4px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
      }

      /* ---- Recordings ---------------------------------------------------- */
      .recordings {
        display: flex;
        flex-direction: column;
        margin: 0 -8px;
        padding: 0;
        list-style: none;
      }
      .rec {
        display: grid;
        grid-template-columns: 24px minmax(0, auto) minmax(0, 1fr) auto;
        align-items: center;
        column-gap: 12px;
        width: 100%;
        min-height: 44px;
        padding: 4px 8px;
        border: none;
        border-radius: 8px;
        background: none;
        color: var(--bn-text);
        font: inherit;
        font-size: 14px;
        line-height: 20px;
        text-align: start;
      }
      button.rec {
        cursor: pointer;
      }
      button.rec:hover,
      .rec[aria-expanded="true"] {
        background: var(--bn-accent-wash);
      }
      .rec .play {
        display: inline-flex;
        color: var(--bn-accent);
        --mdc-icon-size: 24px;
      }
      .rec .play.none {
        color: var(--bn-text-2);
        --mdc-icon-size: 18px;
      }
      .rec .when {
        white-space: nowrap;
      }
      .rec .src {
        display: inline-flex;
        gap: 4px;
        align-items: flex-start;
        min-width: 0;
        color: var(--bn-text-2);
        overflow-wrap: anywhere;
      }
      .rec .src .bn-icon {
        margin-top: 2px;
        --mdc-icon-size: 16px;
      }
      .rec bn-confidence {
        min-width: 4ch;
        text-align: end;
      }
      .recordings bn-spectrogram-player {
        margin: 4px 8px 8px;
        border-radius: var(--bn-radius-image);
        overflow: hidden;
        --bn-player-height: clamp(72px, 24cqw, 120px);
      }
      .actions {
        display: flex;
        justify-content: center;
      }
      .ebird {
        align-self: flex-start;
        margin-inline-start: -12px;
      }
      .ebird .bn-icon {
        --mdc-icon-size: 18px;
      }

      @container bn (max-width: 379px) {
        .body {
          padding-inline: 16px;
        }
        .rec {
          grid-template-columns: 24px minmax(0, 1fr) auto;
          row-gap: 0;
        }
        .rec .src {
          grid-column: 2;
          grid-row: 2;
          font-size: 12px;
          line-height: 16px;
        }
        .rec bn-confidence {
          grid-column: 3;
          grid-row: 1 / span 2;
        }
      }
    `,
  ];

  @property({ attribute: false }) hass?: HomeAssistant;

  /** Attached by `showSpeciesDialog` itself, not by Home Assistant's dialog manager. */
  standalone = false;

  @state() private params?: SpeciesDialogInit;

  @state() private open = false;

  @state() private storeState?: StoreState;

  @state() private week: Part<SpeciesStats | null> = loading();

  @state() private all: Part<SpeciesStats | null> = loading();

  @state() private range: Part<ActivityRangeResponse> = loading();

  @state() private recordings: Recordings = { status: "loading", items: [], total: 0, loadingMore: false };

  @state() private expanded: number | null = null;

  @state() private rangeFocus = RANGE_DAYS - 1;

  @query("dialog") private nativeDialog?: HTMLDialogElement;

  @query(".range bn-tooltip") private rangeTooltip?: BnTooltip;

  private unsubscribe?: () => void;
  private loadedFor?: string;
  private seq = 0;
  private rangeHover = -1;

  // ---- Home Assistant dialog API -------------------------------------------

  async showDialog(params: SpeciesDialogInit): Promise<void> {
    this.seq++;
    this.params = params;
    if (!this.hass && params.hass) this.hass = params.hass;
    this.open = true;
    this.expanded = null;
    this.loadedFor = undefined;
    this.week = loading();
    this.all = loading();
    this.range = loading();
    this.recordings = { status: "loading", items: [], total: 0, loadingMore: false };
    this.rangeFocus = RANGE_DAYS - 1;
    await this.updateComplete;
  }

  closeDialog(): void {
    if (!this.open) return;
    this.open = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.nativeDialog?.open) this.nativeDialog.close();
    fireEvent(this, "dialog-closed", { dialog: this.localName });
    if (this.standalone) this.remove();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  // ---- Data -----------------------------------------------------------------

  private get entryId(): EntryId | undefined {
    return this.params?.entryId || undefined;
  }

  private get scoped(): { entry_id?: EntryId } {
    const id = this.entryId;
    return id ? { entry_id: id } : {};
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has("hass") && this.hass) setMediaHass(this.hass);
    const hass = this.hass;
    const params = this.params;
    if (!this.open || !hass || !params) return;
    const key = `${params.entryId ?? ""}|${params.scientificName}`;
    if (this.loadedFor === key) return;
    this.loadedFor = key;
    this.unsubscribe?.();
    this.unsubscribe = getStore(hass, this.entryId).subscribe((s) => {
      this.storeState = s;
    });
    this.loadPeriod("week");
    this.loadPeriod("all");
    this.loadRange();
    this.loadRecordings(false);
  }

  private loadPeriod(period: Exclude<SpeciesPeriod, "today">): void {
    const hass = this.hass;
    const name = this.params?.scientificName;
    if (!hass || !name) return;
    const seq = this.seq;
    const set = (part: Part<SpeciesStats | null>) => {
      if (seq !== this.seq) return;
      if (period === "week") this.week = part;
      else this.all = part;
    };
    set(loading());
    cachedCommand(hass, { type: "birdnet_go/species", period, ...this.scoped }, 60_000).then(
      (res) =>
        set({
          status: "ready",
          value: res.species.find((r) => r.species.scientific_name === name) ?? null,
        }),
      (err: unknown) => {
        console.warn("BirdNET-Go species dialog:", period, err);
        set({ status: "error", value: null });
      },
    );
  }

  private loadRange(): void {
    const hass = this.hass;
    const name = this.params?.scientificName;
    if (!hass || !name) return;
    this.range = loading();
    cachedCommand(hass, {
      type: "birdnet_go/activity/range",
      days: RANGE_DAYS,
      species: name,
      ...this.scoped,
    }).then(
      (res) => {
        this.range = { status: "ready", value: res };
        this.rangeFocus = Math.max(0, res.days.length - 1);
      },
      (err: unknown) => {
        console.warn("BirdNET-Go species dialog: activity", err);
        this.range = { status: "error", value: null };
      },
    );
  }

  private loadRecordings(more: boolean): void {
    const hass = this.hass;
    const name = this.params?.scientificName;
    if (!hass || !name) return;
    const current = this.recordings;
    const offset = more ? current.items.length : 0;
    this.recordings = more
      ? { ...current, loadingMore: true }
      : { status: "loading", items: [], total: 0, loadingMore: false };
    callCommand(hass, {
      type: "birdnet_go/detections",
      species: name,
      limit: RECORDINGS_PAGE,
      offset,
      ...this.scoped,
    }).then(
      (res) => {
        const items = more ? [...this.recordings.items, ...res.detections] : res.detections;
        this.recordings = { status: "ready", items, total: res.total, loadingMore: false };
      },
      (err: unknown) => {
        console.warn("BirdNET-Go species dialog: detections", err);
        this.recordings = more
          ? { ...this.recordings, loadingMore: false }
          : { status: "error", items: [], total: 0, loadingMore: false };
      },
    );
  }

  // ---- Derived --------------------------------------------------------------

  private t(key: string, vars?: LocalizeVars): string {
    return localize(this.hass, key, vars);
  }

  private get todayRow(): SpeciesStats | null {
    const name = this.params?.scientificName;
    return this.storeState?.snapshot?.species_today.find((r) => r.species.scientific_name === name) ?? null;
  }

  /** The species object, from whichever part has it first. */
  private get species(): Species | null {
    const name = this.params?.scientificName;
    const snapshot = this.storeState?.snapshot;
    return (
      this.todayRow?.species ??
      snapshot?.recent.find((d) => d.species.scientific_name === name)?.species ??
      this.week.value?.species ??
      this.all.value?.species ??
      this.recordings.items[0]?.species ??
      null
    );
  }

  /** The photo credit, which only live detections carry. */
  private get credit() {
    const name = this.params?.scientificName;
    const snapshot = this.storeState?.snapshot;
    const candidates: (Species | undefined | null)[] = [
      this.species,
      snapshot?.recent.find((d) => d.species.scientific_name === name)?.species,
      this.recordings.items.find((d) => d.species.image_credit)?.species,
    ];
    return candidates.find((s) => s?.image_credit)?.image_credit ?? null;
  }

  // ---- Interaction ----------------------------------------------------------

  private readonly onNativeClick = (ev: MouseEvent): void => {
    // A click on the backdrop lands on the <dialog> element itself.
    if (ev.target === this.nativeDialog) this.closeDialog();
  };

  private toggleRecording(detection: Detection): void {
    if (this.expanded === detection.id) {
      this.expanded = null;
      return;
    }
    this.expanded = detection.id;
    void this.updateComplete.then(() => {
      const player = this.renderRoot.querySelector<BnSpectrogramPlayer>(
        `bn-spectrogram-player[data-id="${detection.id}"]`,
      );
      try {
        player?.play();
      } catch {
        // The player shows its own state.
      }
    });
  }

  private rangeColumnText(day: DailyCount): string {
    return this.t("card.species_dialog.range_column", {
      date: formatIsoDate(day.date, this.hass),
      detections: detectionCount(day.count, this.hass),
    });
  }

  private showRangeTip(index: number): void {
    const days = this.range.value?.days ?? [];
    const day = days[index];
    const col = this.renderRoot.querySelector<HTMLElement>(`.col[data-index="${index}"]`);
    if (!day || !col) return;
    this.rangeTooltip?.show(col, this.rangeColumnText(day));
  }

  private readonly onRangePointer = (ev: PointerEvent): void => {
    if (ev.pointerType === "touch") return;
    const cols = ev.currentTarget as HTMLElement;
    const count = this.range.value?.days.length ?? 0;
    const rect = cols.getBoundingClientRect();
    if (!count || rect.width <= 0) return;
    const index = Math.min(count - 1, Math.max(0, Math.floor(((ev.clientX - rect.left) / rect.width) * count)));
    if (index === this.rangeHover) return;
    this.rangeHover = index;
    this.showRangeTip(index);
  };

  private readonly onRangeLeave = (): void => {
    this.rangeHover = -1;
    this.rangeTooltip?.hide();
  };

  private readonly onRangeKeydown = (ev: KeyboardEvent): void => {
    const count = this.range.value?.days.length ?? 0;
    if (!count) return;
    let next = this.rangeFocus;
    if (ev.key === "ArrowRight") next++;
    else if (ev.key === "ArrowLeft") next--;
    else if (ev.key === "Home") next = 0;
    else if (ev.key === "End") next = count - 1;
    else if (ev.key === "Escape") {
      this.rangeTooltip?.hide();
      ev.stopPropagation();
      return;
    } else return;
    ev.preventDefault();
    this.rangeFocus = Math.min(count - 1, Math.max(0, next));
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLElement>(`.col[data-index="${this.rangeFocus}"]`)?.focus();
    });
  };

  // ---- Rendering ----------------------------------------------------------

  protected override render(): TemplateResult | typeof nothing {
    if (!this.open || !this.params) return nothing;
    const body = this.renderBody();
    if (customElements.get("ha-dialog")) {
      return html`<ha-dialog
        open
        hideActions
        .heading=${""}
        aria-label=${this.species?.common_name ?? this.params.scientificName}
        @closed=${(ev: Event) => {
          // Only the dialog's own close, not one bubbling from inside it.
          if (ev.target === ev.currentTarget) this.closeDialog();
        }}
        >${body}</ha-dialog
      >`;
    }
    return html`<dialog
      aria-label=${this.species?.common_name ?? this.params.scientificName}
      @close=${() => this.closeDialog()}
      @click=${this.onNativeClick}
    >
      ${body}
    </dialog>`;
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    const dialog = this.nativeDialog;
    if (this.open && dialog && !dialog.open) {
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute("open", "");
        }
      } else {
        dialog.setAttribute("open", "");
      }
    }
  }

  private renderBody(): TemplateResult {
    const params = this.params as SpeciesDialogInit;
    const species = this.species;
    const fallback = { common_name: params.scientificName, scientific_name: params.scientificName };
    return html`<div class="body">
      <div class="head">
        <bn-species-name
          size="hero"
          heading-level="2"
          .species=${species ?? fallback}
          ?hide-scientific=${!species}
        ></bn-species-name>
        <button
          class="bn-button close"
          type="button"
          dialogInitialFocus
          aria-label=${this.t("card.species_dialog.close")}
          @click=${() => this.closeDialog()}
        >
          ${icon(mdiClose)}
        </button>
      </div>
      <div class="plate">
        <bn-species-image
          .hass=${this.hass}
          .path=${species?.image ?? null}
          loading="eager"
          .alt=${species ? this.t("card.species_dialog.photo_alt", { name: species.common_name }) : ""}
        ></bn-species-image>
        <bn-photo-credit .hass=${this.hass} .credit=${this.credit}></bn-photo-credit>
      </div>
      ${this.renderCounts()} ${this.renderToday()} ${this.renderRange()} ${this.renderRecordings()}
      ${species?.species_code
        ? html`<a
            class="bn-button ebird"
            href="https://ebird.org/species/${encodeURIComponent(species.species_code)}"
            target="_blank"
            rel="noopener noreferrer"
            aria-label=${this.t("card.species_dialog.ebird_label", { name: species.common_name })}
            >${this.t("card.species_dialog.ebird")} ${icon(mdiOpenInNew)}</a
          >`
        : nothing}
    </div>`;
  }

  private renderCounts(): TemplateResult {
    const snapshot = this.storeState?.snapshot;
    const today = snapshot ? (this.todayRow?.count ?? 0) : null;
    const value = (part: Part<SpeciesStats | null>) =>
      part.status === "ready" ? (part.value?.count ?? 0) : null;
    const failed = this.week.status === "error" || this.all.status === "error";
    const firstSeen = this.todayRow?.first_seen ?? this.all.value?.first_seen ?? this.week.value?.first_seen ?? null;
    return html`
      <div class="counts">
        <bn-stat-tile .hass=${this.hass} .value=${today} .label=${this.t("card.species_dialog.count_today")}></bn-stat-tile>
        <bn-stat-tile
          .hass=${this.hass}
          .value=${value(this.week)}
          .label=${this.t("card.species_dialog.count_week")}
        ></bn-stat-tile>
        <bn-stat-tile
          .hass=${this.hass}
          .value=${value(this.all)}
          .label=${this.t("card.species_dialog.count_all")}
        ></bn-stat-tile>
      </div>
      ${failed
        ? this.renderPartError(() => {
            if (this.week.status === "error") this.loadPeriod("week");
            if (this.all.status === "error") this.loadPeriod("all");
          })
        : nothing}
      ${firstSeen
        ? html`<p class="first">
            ${this.t("card.species_dialog.first_heard", { date: formatDate(firstSeen, this.hass) })}
          </p>`
        : nothing}
    `;
  }

  private renderToday(): TemplateResult {
    const snapshot = this.storeState?.snapshot;
    const row = this.todayRow;
    const name = this.species?.common_name ?? "";
    let content: TemplateResult;
    if (!snapshot) content = html`<div class="sk" style="height: 44px"></div>`;
    else if (!row || row.count === 0) content = html`<p class="note">${this.t("card.species_dialog.not_heard_today")}</p>`;
    else
      content = html`<bn-day-ribbon
        interactive
        hour-labels
        .hass=${this.hass}
        .counts=${row.hourly_counts}
        .sun=${snapshot.activity.sun}
        .name=${name}
      ></bn-day-ribbon>`;
    return html`<section class="today">
      <h3>${this.t("card.species_dialog.today_heading")}</h3>
      ${content}
    </section>`;
  }

  private renderRange(): TemplateResult {
    const part = this.range;
    let content: TemplateResult;
    if (part.status === "loading") content = html`<div class="sk" style="height: 100px"></div>`;
    else if (part.status === "error" || !part.value) content = this.renderPartError(() => this.loadRange());
    else content = this.renderRangeChart(part.value.days);
    return html`<section>
      <h3>${this.t("card.species_dialog.range_heading")}</h3>
      ${content}
    </section>`;
  }

  private renderRangeChart(days: DailyCount[]): TemplateResult {
    const hass = this.hass;
    const max = Math.max(0, ...days.map((d) => d.count));
    const total = days.reduce((sum, d) => sum + d.count, 0);
    const peak = days.findIndex((d) => d.count === max);
    const summary =
      total === 0
        ? this.t("card.species_dialog.range_summary_empty")
        : this.t("card.species_dialog.range_summary", {
            detections: detectionCount(total, hass),
            date: formatIsoDate(days[peak]?.date ?? "", hass),
          });
    const focus = Math.min(this.rangeFocus, days.length - 1);
    const first = days[0];
    const last = days[days.length - 1];
    return html`<div class="range">
      <div class="peak-label" aria-hidden="true">
        ${total > 0
          ? html`<span style="left: ${(((peak + 0.5) / days.length) * 100).toFixed(2)}%"
              >${formatCount(max, hass?.locale)}</span
            >`
          : nothing}
      </div>
      <div
        class="columns"
        style="--days: ${days.length}"
        role="group"
        aria-label=${summary}
        @pointermove=${this.onRangePointer}
        @pointerleave=${this.onRangeLeave}
        @keydown=${this.onRangeKeydown}
        @focusout=${() => this.rangeTooltip?.hide()}
      >
        ${days.map(
          (day, i) =>
            html`<span
              class="col"
              data-index=${i}
              ?data-zero=${day.count === 0}
              role="img"
              aria-label=${this.rangeColumnText(day)}
              tabindex=${i === focus ? "0" : "-1"}
              @focus=${() => {
                this.rangeFocus = i;
                this.showRangeTip(i);
              }}
              ><span style="height: ${max > 0 ? ((day.count / max) * 100).toFixed(1) : 0}%"></span
            ></span>`,
        )}
      </div>
      <div class="range-axis" aria-hidden="true">
        <span>${first ? formatIsoDate(first.date, hass) : ""}</span>
        <span>${last ? formatIsoDate(last.date, hass) : ""}</span>
      </div>
      <bn-tooltip manual .hass=${hass}></bn-tooltip>
      <table class="bn-sr-only">
        <caption>
          ${this.t("card.species_dialog.range_caption")}
        </caption>
        <thead>
          <tr>
            <th scope="col">${this.t("card.species_dialog.range_date")}</th>
            <th scope="col">${this.t("card.species_dialog.range_count")}</th>
          </tr>
        </thead>
        <tbody>
          ${days.map(
            (d) =>
              html`<tr>
                <th scope="row">${formatIsoDate(d.date, hass)}</th>
                <td>${d.count}</td>
              </tr>`,
          )}
        </tbody>
      </table>
    </div>`;
  }

  private whenText(detection: Detection): string {
    const time = formatTime(detection.detected_at, this.hass);
    const day = localDate(detection.detected_at);
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (day === localDate(now)) return `${time} ${this.t("card.species_dialog.today")}`;
    if (day === localDate(yesterday)) return `${time} ${this.t("card.species_dialog.yesterday")}`;
    return `${time}, ${formatDate(detection.detected_at, this.hass)}`;
  }

  private renderRecordings(): TemplateResult {
    const rec = this.recordings;
    let content: TemplateResult;
    if (rec.status === "loading") {
      content = html`<div class="sk" style="height: 44px"></div>
        <div class="sk" style="height: 44px"></div>`;
    } else if (rec.status === "error") {
      content = this.renderPartError(() => this.loadRecordings(false));
    } else if (rec.items.length === 0) {
      content = html`<p class="note">${this.t("card.species_dialog.no_recordings")}</p>`;
    } else {
      content = html`<ul class="recordings">
          ${rec.items.map((d) => this.renderRecording(d))}
        </ul>
        ${rec.items.length < rec.total
          ? html`<div class="actions">
              <button
                class="bn-button more"
                type="button"
                ?disabled=${rec.loadingMore}
                @click=${() => this.loadRecordings(true)}
              >
                ${this.t("card.species_dialog.show_more")}
              </button>
            </div>`
          : nothing}`;
    }
    return html`<section>
      <h3>${this.t("card.species_dialog.recordings_heading")}</h3>
      ${content}
    </section>`;
  }

  private renderRecording(detection: Detection): TemplateResult {
    const when = this.whenText(detection);
    const hasMedia = Boolean(detection.media.audio || detection.media.spectrogram);
    const expanded = this.expanded === detection.id;
    const inner = html`
      <span class="play ${hasMedia ? "" : "none"}">${hasMedia ? icon(mdiPlay) : nothing}</span>
      <span class="when">${when}</span>
      <span class="src">
        ${detection.source ? html`${icon(mdiMicrophone)}<span>${detection.source.name}</span>` : nothing}
      </span>
      <bn-confidence variant="figure" .hass=${this.hass} .value=${detection.confidence}></bn-confidence>
    `;
    const name = detection.species.common_name;
    return html`<li>
      ${hasMedia
        ? html`<button
            class="rec"
            type="button"
            aria-expanded=${expanded ? "true" : "false"}
            aria-label=${this.t("card.species_dialog.recording_row", { time: when })}
            @click=${() => this.toggleRecording(detection)}
          >
            ${inner}
          </button>`
        : html`<div class="rec" title=${this.t("card.species_dialog.no_clip")}>${inner}</div>`}
      ${expanded
        ? html`<bn-spectrogram-player
            data-id=${detection.id}
            .hass=${this.hass}
            .spectrogram=${detection.media.spectrogram}
            .audio=${detection.media.audio}
            .label=${this.t("card.species_dialog.recording_label", { name, time: when })}
          ></bn-spectrogram-player>`
        : nothing}
    </li>`;
  }

  private renderPartError(retry: () => void): TemplateResult {
    return html`<p class="part-error" role="alert">
      <span>${this.t("card.species_dialog.part_failed")}</span>
      <button class="bn-button" type="button" @click=${retry}>${this.t("card.species_dialog.retry")}</button>
    </p>`;
  }
}

defineElement(SPECIES_DIALOG_TAG, BirdnetGoSpeciesDialog);

declare global {
  interface HTMLElementTagNameMap {
    "birdnet-go-species-dialog": BirdnetGoSpeciesDialog;
  }
}
