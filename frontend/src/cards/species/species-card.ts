/**
 * `birdnet-go-species-card`: a ranked list of species for a period
 * (architecture.md §16.2, §18.2).
 *
 * Today comes live from the store; week and all time come from
 * `birdnet_go/species` when chosen, and are fetched again when the
 * snapshot's week or all-time totals change, at most once a minute.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import "../../components/bn-badge";
import "../../components/bn-day-ribbon";
import "../../components/bn-relative-time";
import "../../components/bn-segmented";
import "../../components/bn-species-image";
import "../../components/bn-state";
import type { SegmentedOption } from "../../components/bn-segmented";
import { detectionCount } from "../../components/text";
import { cachedCommand } from "../../data/commands";
import { languageOf } from "../../localize/localize";
import type {
  Snapshot,
  SpeciesCardConfig,
  SpeciesPeriod,
  SpeciesSort,
  SpeciesStats,
} from "../../types/contract";
import type { LovelaceCardEditor } from "../../types/ha";
import { formatCount } from "../../util/format";
import { icon } from "../../util/icons";
import { formatRelative } from "../../util/time";
import { BirdnetGoBaseCard, CardConfigError } from "../base-card";
import { showSpeciesDialog } from "./dialog";
import { SORTS, sortSpecies } from "./sort";

export const PERIODS: readonly SpeciesPeriod[] = ["today", "week", "all"];
export const ROWS_MAX = 50;
/** Week and all-time lists are fetched again at most this often. */
export const REFETCH_MIN_MS = 60_000;
/** Below this card width the toggle says "All" instead of "All time". */
const NARROW_PX = 340;

export const SPECIES_DEFAULTS = {
  period: "today",
  show_period_toggle: true,
  sort: "count",
  rows: 8,
  show_heat_strip: true,
  show_images: true,
} as const satisfies Partial<SpeciesCardConfig>;

const mdiSort = "M3,13H15V11H3M3,6V8H21V6M3,18H9V16H3V18Z";
const mdiCheck = "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z";

type RemotePeriod = Exclude<SpeciesPeriod, "today">;

interface PeriodData {
  status: "loading" | "ready" | "error";
  rows: SpeciesStats[];
  /** The snapshot total the rows were fetched for. */
  key: number | null;
  fetchedAt: number;
}

interface ListView {
  status: "loading" | "ready" | "error";
  rows: SpeciesStats[];
}

export class BirdnetGoSpeciesCard extends BirdnetGoBaseCard<SpeciesCardConfig> {
  protected readonly cardKey = "species";

  static override styles = [
    ...BirdnetGoBaseCard.styles,
    css`
      /* ---- Header and controls ------------------------------------------- */
      .bn-header {
        align-items: center;
        flex-wrap: wrap;
        row-gap: 8px;
      }
      .bn-title {
        flex: 1 1 auto;
      }
      .controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 4px 8px;
        margin-inline-start: auto;
        min-width: 0;
      }
      .toolbar {
        display: flex;
        justify-content: flex-end;
        min-width: 0;
      }
      .sort {
        margin-block: -10px;
        margin-inline-end: -10px;
        color: var(--bn-text-2);
      }
      .sort:hover,
      .sort[aria-expanded="true"] {
        color: var(--bn-text);
      }
      .menu {
        position: fixed;
        inset: auto;
        margin: 0;
        min-width: 200px;
        max-width: calc(100vw - 16px);
        padding: 4px;
        border: 1px solid var(--bn-rule);
        border-radius: var(--bn-radius-image);
        background: var(--bn-surface);
        color: var(--bn-text);
        box-shadow: var(--ha-card-box-shadow, 0 2px 8px rgba(0, 0, 0, 0.2));
      }
      .menu:not([popover]) {
        display: none;
        z-index: 8;
      }
      .menu:not([popover]).open {
        display: block;
      }
      .menu-label {
        margin: 0;
        padding: 8px 12px 4px;
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
      }
      .menu button {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-height: 44px;
        padding: 0 12px;
        border: none;
        border-radius: 6px;
        background: none;
        color: inherit;
        font: inherit;
        font-size: 14px;
        text-align: start;
        cursor: pointer;
      }
      .menu button:hover,
      .menu button:focus-visible {
        background: var(--bn-accent-wash);
      }
      .menu .check {
        display: inline-flex;
        width: 20px;
        color: var(--bn-accent);
        --mdc-icon-size: 20px;
      }

      /* ---- List: wide, 560 px and up ------------------------------------ */
      .species {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .list {
        --photo-w: 40px;
        --strip-w: 168px;
        /* The name column fills first, up to the width that keeps a long
           name and its New badge on one line; the bar takes what is left
           (at least 80 px). A fixed limit, so every row's bar starts at the
           same x. */
        --name-w: 17.5rem;
        --bar-min: 80px;
        display: flex;
        flex-direction: column;
        margin: -6px -8px;
        padding: 0;
        list-style: none;
        transition: opacity 200ms ease-out;
      }
      .list[data-strip="off"] {
        --strip-w: 0px;
      }
      .list[data-loading] {
        opacity: 0.6;
      }
      .row {
        display: grid;
        grid-template-columns:
          var(--photo-w) minmax(0, var(--name-w)) var(--strip-w) minmax(var(--bar-min), 1fr)
          var(--count-w, 3ch);
        grid-template-areas:
          "photo common strip bar count"
          "photo sci strip bar count";
        column-gap: 12px;
        align-items: center;
        width: 100%;
        min-height: 44px;
        padding: 6px 8px;
        border: none;
        border-radius: 8px;
        background: none;
        color: var(--bn-text);
        font: inherit;
        text-align: start;
        cursor: pointer;
      }
      .list[data-images="off"] .row {
        grid-template-columns: minmax(0, var(--name-w)) var(--strip-w) minmax(var(--bar-min), 1fr) var(--count-w, 3ch);
        grid-template-areas:
          "common strip bar count"
          "sci strip bar count";
      }
      .row:hover {
        background: var(--bn-accent-wash);
      }
      .photo {
        grid-area: photo;
        width: var(--photo-w);
        align-self: center;
      }
      .common {
        grid-area: common;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px 8px;
        align-self: end;
        min-width: 0;
      }
      .name {
        min-width: 0;
        font-size: 16px;
        line-height: 22px;
        overflow-wrap: anywhere;
      }
      .badge {
        display: inline-flex;
      }
      .sci {
        grid-area: sci;
        align-self: start;
        min-width: 0;
        color: var(--bn-text-2);
        font-size: 12px;
        font-style: italic;
        line-height: 16px;
        overflow-wrap: anywhere;
      }
      .strip {
        grid-area: strip;
        min-width: 0;
      }
      .strip bn-day-ribbon {
        width: 100%;
      }
      .last {
        color: var(--bn-text-2);
        font-size: 12px;
        line-height: 16px;
        overflow-wrap: anywhere;
      }
      .bar {
        grid-area: bar;
        display: block;
        height: 8px;
      }
      .fill {
        display: block;
        height: 100%;
        min-width: 2px;
        background: var(--bn-accent);
        border-start-end-radius: 4px;
        border-end-end-radius: 4px;
      }
      .count {
        grid-area: count;
        font-size: 16px;
        line-height: 22px;
        font-variant-numeric: tabular-nums;
        text-align: end;
        white-space: nowrap;
      }
      .more {
        align-self: center;
      }
      .list-message {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        margin: 0;
        max-width: 60ch;
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
      }
      .list-message .bn-button {
        margin-inline-start: -12px;
      }
      .list-message span {
        flex-basis: 100%;
      }

      /* ---- Skeleton ------------------------------------------------------ */
      .sk-row {
        display: flex;
        align-items: center;
        gap: 12px;
        height: 44px;
      }
      .sk-thumb {
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: var(--bn-radius-image);
      }
      .sk-line {
        flex: 1;
        max-width: 55%;
      }
      .sk-count {
        width: 3ch;
        margin-inline-start: auto;
      }

      /* ---- Wide but tight: 560 to 719 px ---------------------------------- */
      /* The strip and the bar give up a little so a long name and its badge
         still fit on one line. */
      @container bn (max-width: 719px) {
        .list {
          --strip-w: 144px;
          --bar-min: 56px;
        }
        .list[data-strip="off"] {
          --strip-w: 0px;
        }
      }

      /* ---- Medium: 340 to 559 px ----------------------------------------- */
      @container bn (max-width: 559px) {
        .row {
          grid-template-columns: var(--photo-w) minmax(0, 1fr) var(--count-w, 3ch);
          grid-template-areas:
            "photo common count"
            "photo sci count"
            "photo strip count"
            "photo bar count";
          align-items: start;
        }
        .list[data-images="off"] .row {
          grid-template-columns: minmax(0, 1fr) var(--count-w, 3ch);
          grid-template-areas:
            "common count"
            "sci count"
            "strip count"
            "bar count";
        }
        .photo,
        .common,
        .sci {
          align-self: start;
        }
        .strip {
          margin-top: 6px;
        }
        .bar {
          height: 4px;
          margin-top: 6px;
        }
        .list[data-strip="off"] .strip {
          display: none;
        }
      }

      /* ---- Narrow: below 340 px ------------------------------------------ */
      @container bn (max-width: 339px) {
        .bn-header .controls {
          display: contents;
        }
        .bn-header .period {
          order: 3;
          flex-basis: 100%;
        }
        .toolbar {
          justify-content: space-between;
        }
        .list {
          --photo-w: 32px;
        }
        .row,
        .list[data-images="off"] .row {
          column-gap: 10px;
        }
        .row {
          grid-template-areas:
            "photo common count"
            "photo sci sci"
            "photo strip strip";
        }
        .list[data-images="off"] .row {
          grid-template-areas:
            "common count"
            "sci sci"
            "strip strip";
        }
        .badge {
          flex-basis: 100%;
        }
        .strip {
          margin-top: 4px;
        }
        .bar {
          display: none;
        }
        .sk-thumb {
          width: 32px;
          height: 32px;
        }
      }
      @container bn (max-width: 279px) {
        .sci {
          display: none;
        }
      }
    `,
  ];

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./species-editor");
    return document.createElement("birdnet-go-species-card-editor") as LovelaceCardEditor;
  }

  static getStubConfig(): SpeciesCardConfig {
    return { type: "custom:birdnet-go-species-card" };
  }

  /** The period shown: the config's, then the viewer's choice. */
  @state() private period: SpeciesPeriod = SPECIES_DEFAULTS.period;

  @state() private sort: SpeciesSort = SPECIES_DEFAULTS.sort;

  @state() private expanded = false;

  @state() private menuOpen = false;

  @state() private narrow = false;

  @state() private remote: Partial<Record<RemotePeriod, PeriodData>> = {};

  /** Rows of the last ready list, shown dimmed while another period loads. */
  private lastRows: SpeciesStats[] | null = null;
  private remoteEntry: string | null = null;
  private requestSeq: Record<RemotePeriod, number> = { week: 0, all: 0 };
  private refetchTimer: ReturnType<typeof setTimeout> | undefined;
  private resizeObserver?: ResizeObserver;

  // ---- Config -------------------------------------------------------------

  protected override defaults(): Partial<SpeciesCardConfig> {
    return { ...SPECIES_DEFAULTS };
  }

  protected override validateConfig(config: SpeciesCardConfig): void {
    const { period, show_period_toggle, sort, rows, show_heat_strip, show_images } = config;
    if (!PERIODS.includes(period as SpeciesPeriod)) {
      throw new CardConfigError("period must be today, week or all");
    }
    if (!SORTS.includes(sort as SpeciesSort)) {
      throw new CardConfigError("sort must be count, recent, name or confidence");
    }
    if (typeof rows !== "number" || !Number.isInteger(rows) || rows < 0 || rows > ROWS_MAX) {
      throw new CardConfigError(`rows must be a whole number from 0 to ${ROWS_MAX}`);
    }
    for (const [name, value] of Object.entries({ show_period_toggle, show_heat_strip, show_images })) {
      if (typeof value !== "boolean") throw new CardConfigError(`${name} must be true or false`);
    }
  }

  override setConfig(config: unknown): void {
    const previous = this.config;
    super.setConfig(config);
    const next = this.config as SpeciesCardConfig;
    if (!previous || previous.period !== next.period) this.period = next.period ?? "today";
    if (!previous || previous.sort !== next.sort) this.sort = next.sort ?? "count";
  }

  override getCardSize(): number {
    const rows = this.config?.rows ?? SPECIES_DEFAULTS.rows;
    return 2 + Math.ceil(Math.min(rows === 0 ? 12 : rows, 12) * 0.9);
  }

  // ---- Lifecycle ----------------------------------------------------------

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver === "function") {
      this.resizeObserver ??= new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect.width ?? 0;
        const narrow = width > 0 && width < NARROW_PX;
        if (narrow !== this.narrow) this.narrow = narrow;
      });
      this.resizeObserver.observe(this);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    clearTimeout(this.refetchTimer);
    this.refetchTimer = undefined;
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    this.syncRemote();
  }

  // ---- Week and all-time data -------------------------------------------------

  private totalFor(period: RemotePeriod, snapshot: Snapshot): number | null {
    return period === "week" ? snapshot.summary.detections_week : snapshot.summary.species_total;
  }

  /** Fetch the shown period when it is missing or its total changed. */
  private syncRemote(): void {
    const snapshot = this.snapshot;
    if (!snapshot || !this.hass) return;
    const entry = snapshot.entry.entry_id;
    if (entry !== this.remoteEntry) {
      this.remoteEntry = entry;
      this.remote = {};
      this.lastRows = null;
    }
    const period = this.period;
    if (period === "today") return;
    const data = this.remote[period];
    const key = this.totalFor(period, snapshot);
    if (!data) {
      this.fetchPeriod(period);
      return;
    }
    if (data.status !== "ready" || data.key === key) return;
    const wait = data.fetchedAt + REFETCH_MIN_MS - Date.now();
    if (wait <= 0) {
      this.fetchPeriod(period);
    } else if (!this.refetchTimer) {
      this.refetchTimer = setTimeout(() => {
        this.refetchTimer = undefined;
        this.requestUpdate();
      }, wait);
    }
  }

  private fetchPeriod(period: RemotePeriod): void {
    const hass = this.hass;
    const snapshot = this.snapshot;
    if (!hass || !snapshot) return;
    const seq = ++this.requestSeq[period];
    const key = this.totalFor(period, snapshot);
    const previous = this.remote[period];
    this.remote = {
      ...this.remote,
      [period]: {
        status: previous?.status === "ready" ? "ready" : "loading",
        rows: previous?.rows ?? [],
        key: previous?.key ?? null,
        fetchedAt: Date.now(),
      },
    };
    const entryId = this.config?.entry_id || snapshot.entry.entry_id;
    cachedCommand(hass, { type: "birdnet_go/species", period, entry_id: entryId }, REFETCH_MIN_MS).then(
      (res) => {
        if (seq !== this.requestSeq[period]) return;
        this.remote = {
          ...this.remote,
          [period]: { status: "ready", rows: res.species, key, fetchedAt: Date.now() },
        };
      },
      (err: unknown) => {
        if (seq !== this.requestSeq[period]) return;
        console.warn("BirdNET-Go species card: could not load", period, err);
        const current = this.remote[period];
        // A failed refresh keeps the list that was already shown (§17.4).
        if (current?.status === "ready" && current.key !== null) {
          this.remote = { ...this.remote, [period]: { ...current, fetchedAt: Date.now() } };
          return;
        }
        this.remote = {
          ...this.remote,
          [period]: { status: "error", rows: [], key: null, fetchedAt: Date.now() },
        };
      },
    );
  }

  private retry(): void {
    if (this.period !== "today") this.fetchPeriod(this.period);
  }

  private listFor(snapshot: Snapshot): ListView {
    if (this.period === "today") return { status: "ready", rows: snapshot.species_today };
    const data = this.remote[this.period];
    if (!data || data.status === "loading") return { status: "loading", rows: [] };
    return { status: data.status, rows: data.rows };
  }

  // ---- Interaction ----------------------------------------------------------

  private choosePeriod(period: SpeciesPeriod): void {
    if (period === this.period) return;
    this.period = period;
    this.expanded = false;
  }

  private chooseSort(sort: SpeciesSort): void {
    this.sort = sort;
    this.closeMenu(true);
  }

  private openSpecies(row: SpeciesStats): void {
    showSpeciesDialog(this, {
      entryId: this.snapshot?.entry.entry_id ?? this.config?.entry_id,
      scientificName: row.species.scientific_name,
    });
  }

  private get menu(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".menu");
  }

  private get sortButton(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".sort");
  }

  private toggleMenu(): void {
    if (this.menuOpen) this.closeMenu(false);
    else this.openMenu();
  }

  private openMenu(): void {
    const menu = this.menu;
    const button = this.sortButton;
    if (!menu || !button) return;
    this.menuOpen = true;
    if (typeof menu.showPopover === "function" && menu.hasAttribute("popover")) {
      try {
        menu.showPopover();
      } catch {
        // Already open.
      }
    } else {
      menu.classList.add("open");
    }
    const rect = button.getBoundingClientRect();
    const width = menu.getBoundingClientRect().width || 200;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${left}px`;
    const checked =
      menu.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.querySelector<HTMLElement>("button");
    checked?.focus();
  }

  private closeMenu(focusButton: boolean): void {
    const menu = this.menu;
    if (menu) {
      if (typeof menu.hidePopover === "function" && menu.hasAttribute("popover")) {
        try {
          if (menu.matches(":popover-open")) menu.hidePopover();
        } catch {
          // Not open.
        }
      }
      menu.classList.remove("open");
    }
    this.menuOpen = false;
    if (focusButton) this.sortButton?.focus();
  }

  private readonly onMenuToggle = (ev: Event): void => {
    // Light dismiss (Escape, a click elsewhere) closes the popover by itself.
    if ((ev as ToggleEvent).newState === "closed" && this.menuOpen) this.menuOpen = false;
  };

  private readonly onMenuKeydown = (ev: KeyboardEvent): void => {
    const items = [...(this.menu?.querySelectorAll<HTMLElement>("button") ?? [])];
    const focused = this.renderRoot.querySelector<HTMLElement>(".menu button:focus");
    const index = Math.max(0, focused ? items.indexOf(focused) : 0);
    let next = index;
    switch (ev.key) {
      case "ArrowDown":
        next = (index + 1) % items.length;
        break;
      case "ArrowUp":
        next = (index - 1 + items.length) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      case "Escape":
        ev.preventDefault();
        this.closeMenu(true);
        return;
      case "Tab":
        this.closeMenu(false);
        return;
      default:
        return;
    }
    ev.preventDefault();
    items[next]?.focus();
  };

  // ---- Rendering ----------------------------------------------------------

  private periodOptions(): SegmentedOption[] {
    const all = this.localize("card.species.period_all");
    return [
      { value: "today", label: this.localize("card.species.period_today") },
      { value: "week", label: this.localize("card.species.period_week") },
      {
        value: "all",
        label: this.narrow ? this.localize("card.species.period_all_short") : all,
        ariaLabel: all,
      },
    ];
  }

  private renderControls(): TemplateResult {
    const config = this.config;
    return html`<div class="controls">
      ${config?.show_period_toggle
        ? html`<bn-segmented
            class="period"
            .hass=${this.hass}
            .options=${this.periodOptions()}
            .value=${this.period}
            .label=${this.localize("card.species.period_label")}
            @value-changed=${(ev: CustomEvent<{ value: SpeciesPeriod }>) => this.choosePeriod(ev.detail.value)}
          ></bn-segmented>`
        : nothing}
      <button
        class="bn-button sort"
        type="button"
        aria-haspopup="menu"
        aria-expanded=${this.menuOpen ? "true" : "false"}
        aria-label=${this.localize("card.species.sort_button")}
        title=${this.localize("card.species.sort_button")}
        @click=${this.toggleMenu}
      >
        ${icon(mdiSort)}
      </button>
      <div
        class="menu"
        popover="auto"
        role="menu"
        aria-label=${this.localize("card.species.sort_label")}
        @toggle=${this.onMenuToggle}
        @keydown=${this.onMenuKeydown}
      >
        <p class="menu-label" aria-hidden="true">${this.localize("card.species.sort_label")}</p>
        ${SORTS.map(
          (sort) =>
            html`<button
              type="button"
              role="menuitemradio"
              aria-checked=${sort === this.sort ? "true" : "false"}
              tabindex="-1"
              data-sort=${sort}
              @click=${() => this.chooseSort(sort)}
            >
              <span class="check">${sort === this.sort ? icon(mdiCheck) : nothing}</span>
              <span>${this.localize(`card.species.sort_${sort}`)}</span>
            </button>`,
        )}
      </div>
    </div>`;
  }

  private get hasTitle(): boolean {
    return Boolean(this.config?.title ?? this.defaultTitle());
  }

  protected override renderHeaderActions(_snapshot: Snapshot | null): TemplateResult {
    return this.renderControls();
  }

  protected override renderSkeleton(): TemplateResult {
    const configured = this.config?.rows ?? SPECIES_DEFAULTS.rows;
    const count = configured === 0 ? 8 : Math.min(configured, 8);
    const images = this.config?.show_images !== false;
    return html`${Array.from(
      { length: count },
      (_, i) =>
        html`<div class="sk-row">
          ${images ? html`<div class="bn-block sk-thumb"></div>` : nothing}
          <div class="bn-block sk-line" style="max-width: ${55 - (i % 3) * 10}%"></div>
          <div class="bn-block sk-count"></div>
        </div>`,
    )}`;
  }

  protected renderContent(snapshot: Snapshot): TemplateResult {
    const view = this.listFor(snapshot);
    return html`
      ${this.hasTitle ? nothing : html`<div class="toolbar">${this.renderControls()}</div>`}
      <div class="species">${this.renderList(snapshot, view)}</div>
    `;
  }

  private renderList(snapshot: Snapshot, view: ListView): TemplateResult {
    if (view.status === "error") {
      return html`<p class="list-message" role="alert">
        <span>${this.localize("card.species.load_failed")}</span>
        <button class="bn-button" type="button" @click=${() => this.retry()}>
          ${this.localize("card.species.retry")}
        </button>
      </p>`;
    }
    if (view.status === "loading") {
      // The previous list stays, dimmed, until the new one arrives (§18.2).
      return this.lastRows
        ? this.renderRows(this.lastRows, true)
        : html`<div class="bn-skeleton" aria-busy="true">${this.renderSkeleton()}</div>`;
    }
    if (view.rows.length === 0) {
      this.lastRows = null;
      return this.renderEmptyList(snapshot);
    }
    const language = languageOf(this.hass);
    const rows = sortSpecies(view.rows, this.sort, language);
    this.lastRows = rows;
    return this.renderRows(rows, false);
  }

  private renderEmptyList(snapshot: Snapshot): TemplateResult {
    if (this.period === "today") {
      const week = snapshot.summary.detections_week ?? 0;
      return html`<p class="list-message">
        <span>${this.localize("card.species.empty_today")}</span>
        ${week > 0 && this.config?.show_period_toggle !== false
          ? html`<button class="bn-button" type="button" @click=${() => this.choosePeriod("week")}>
              ${this.localize("card.species.show_week")}
            </button>`
          : nothing}
      </p>`;
    }
    return html`<p class="list-message"><span>${this.localize("card.species.empty_period")}</span></p>`;
  }

  private renderRows(rows: SpeciesStats[], loading: boolean): TemplateResult {
    const config = this.config;
    const limit = config?.rows ?? SPECIES_DEFAULTS.rows;
    const visible = limit === 0 || this.expanded ? rows : rows.slice(0, limit);
    const max = Math.max(1, ...rows.map((r) => r.count));
    const locale = this.hass?.locale;
    const countChars = Math.max(2, ...visible.map((r) => formatCount(r.count, locale).length));
    const day = this.period === "today";
    const ribbon = day && config?.show_heat_strip !== false;
    const stripOn = ribbon || !day;
    const periodName = this.localize(`card.species.period_${this.period}`);
    return html`
      <ul
        class="list"
        style="--count-w: ${countChars}ch"
        data-images=${config?.show_images === false ? "off" : "on"}
        data-strip=${stripOn ? "on" : "off"}
        ?data-loading=${loading}
        aria-busy=${loading ? "true" : "false"}
        aria-label=${this.localize("card.species.list_label", { period: periodName })}
      >
        ${visible.map((row) => this.renderRow(row, max, ribbon, day))}
      </ul>
      ${limit > 0 && rows.length > limit
        ? html`<button
            class="bn-button more"
            type="button"
            aria-expanded=${this.expanded ? "true" : "false"}
            @click=${() => {
              this.expanded = !this.expanded;
            }}
          >
            ${this.expanded
              ? this.localize("card.species.show_fewer")
              : this.localize("card.species.show_all", { count: formatCount(rows.length, this.hass?.locale) })}
          </button>`
        : nothing}
    `;
  }

  private renderRow(row: SpeciesStats, max: number, ribbon: boolean, day: boolean): TemplateResult {
    const species = row.species;
    const detections = detectionCount(row.count, this.hass);
    let label = this.localize(row.is_new ? "card.species.row_label_new" : "card.species.row_label", {
      name: species.common_name,
      detections,
    });
    if (!day && row.last_heard) {
      label += `, ${this.localize("card.species.last_heard", { time: formatRelative(row.last_heard, this.hass) })}`;
    }
    const width = Math.max(0, Math.min(100, (row.count / max) * 100));
    return html`<li>
      <button class="row" type="button" aria-label=${label} @click=${() => this.openSpecies(row)}>
        ${this.config?.show_images === false
          ? nothing
          : html`<bn-species-image class="photo" .hass=${this.hass} .path=${species.image}></bn-species-image>`}
        <span class="common">
          <span class="name">${species.common_name}</span>
          ${row.is_new ? html`<span class="badge"><bn-badge kind="new" .hass=${this.hass}></bn-badge></span>` : nothing}
        </span>
        <span class="sci">${species.scientific_name}</span>
        ${ribbon
          ? html`<span class="strip"
              ><bn-day-ribbon .hass=${this.hass} .counts=${row.hourly_counts} .name=${species.common_name}></bn-day-ribbon
            ></span>`
          : !day
            ? html`<span class="strip last">
                ${row.last_heard
                  ? html`<bn-relative-time .hass=${this.hass} .datetime=${row.last_heard}></bn-relative-time>`
                  : nothing}
              </span>`
            : nothing}
        <span class="bar" aria-hidden="true"><span class="fill" style="width: ${width.toFixed(1)}%"></span></span>
        <span class="count">${formatCount(row.count, this.hass?.locale)}</span>
      </button>
    </li>`;
  }
}
