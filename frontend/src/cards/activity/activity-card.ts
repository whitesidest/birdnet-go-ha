/**
 * `birdnet-go-activity-card`: when birds were heard, by hour for a day and
 * by day for a week (architecture.md §16.4, §18.4).
 *
 * Today comes from the live snapshot; other dates from
 * `birdnet_go/activity/day`, and 14 or 30 days from
 * `birdnet_go/activity/range`. While another date or range loads, the
 * previous chart stays at 60% opacity.
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { state } from "lit/decorators.js";
import "../../components/bn-segmented";
import "../../components/bn-state";
import { icon } from "../../components/icons";
import { detectionCount } from "../../components/text";
import { cachedCommand } from "../../data/commands";
import { languageOf } from "../../localize/localize";
import type {
  ActivityCardConfig,
  ActivitySummary,
  ActivityView,
  ISODate,
  Snapshot,
} from "../../types/contract";
import type { LovelaceCardEditor } from "../../types/ha";
import { formatIsoDate } from "../../util/time";
import { BirdnetGoBaseCard, CardConfigError } from "../base-card";
import { showSpeciesDialog } from "../species/dialog";
import "./day-chart";
import type { SpeciesSelectDetail } from "./day-chart";
import { mdiChevronLeft, mdiChevronRight } from "./icons";
import {
  addDays,
  dayFromResponse,
  dayFromSnapshot,
  isDayEmpty,
  isRangeEmpty,
  rangeFromDays,
  relativeDay,
  type DayModel,
  type RangeModel,
} from "./transforms";
import "./week-chart";
import type { DaySelectDetail } from "./week-chart";

export const ROWS_MAX = 20;
export const DAY_OPTIONS = [7, 14, 30] as const;

export const ACTIVITY_DEFAULTS = {
  view: "day",
  show_view_toggle: true,
  rows: 6,
  days: 7,
  show_sun: true,
} as const satisfies Partial<ActivityCardConfig>;

/** How long another date's answer is reused: 60 s, 10 minutes before today (§10.7). */
const TODAY_TTL_MS = 60_000;
const PAST_TTL_MS = 600_000;

type LoadState = "loading" | "error";

export class BirdnetGoActivityCard extends BirdnetGoBaseCard<ActivityCardConfig> {
  protected readonly cardKey = "activity";

  static override styles = [
    ...BirdnetGoBaseCard.styles,
    css`
      .activity {
        display: flex;
        flex-direction: column;
        gap: 12px;
        min-width: 0;
      }
      .toggle-row {
        display: flex;
        justify-content: flex-end;
      }
      .subhead {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0 16px;
        min-height: 44px;
      }
      .stepper {
        display: flex;
        align-items: center;
        min-width: 0;
        margin-inline-start: -12px;
      }
      .step {
        flex: none;
        display: inline-grid;
        place-items: center;
        width: 44px;
        height: 44px;
        padding: 0;
        border: none;
        border-radius: 50%;
        background: none;
        color: var(--bn-text);
        cursor: pointer;
        --mdc-icon-size: 22px;
      }
      .step:hover:not(:disabled) {
        background: var(--bn-accent-wash);
      }
      .step:disabled {
        color: var(--bn-text-2);
        opacity: 0.4;
        cursor: default;
      }
      .date,
      .range-label {
        min-width: 0;
        font-size: 16px;
        line-height: 22px;
        overflow-wrap: anywhere;
      }
      .date {
        padding-inline: 4px;
      }
      .total {
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .chart {
        min-width: 0;
        transition: opacity var(--bn-duration) ease-out;
      }
      .chart[data-loading] {
        opacity: 0.6;
      }
      .chart-error .bn-button {
        margin-inline-start: -12px;
      }

      /* Skeleton (§17.6): the same blocks and heights as the loaded layout. */
      .sk-subhead {
        width: min(60%, 220px);
        height: 22px;
        margin-block: 11px;
      }
      .sk-strip {
        height: 56px;
        margin-top: 20px;
        margin-bottom: 8px;
      }
      .sk-row {
        height: 14px;
        margin-block: 11px;
      }
      .sk-week {
        height: 138px;
      }

      /* Narrow: the total moves under the date. */
      @container bn (max-width: 339px) {
        .subhead {
          flex-direction: column;
          align-items: flex-start;
        }
        .subhead .total {
          padding-inline-start: 36px;
        }
        .subhead.week .total {
          padding-inline-start: 0;
        }
      }
    `,
  ];

  static async getConfigElement(): Promise<LovelaceCardEditor> {
    await import("./activity-editor");
    return document.createElement("birdnet-go-activity-card-editor") as LovelaceCardEditor;
  }

  static getStubConfig(): ActivityCardConfig {
    return { type: "custom:birdnet-go-activity-card" };
  }

  /** The view on screen: config `view`, then the viewer's choice. */
  @state() private view: ActivityView = "day";

  /** The date on screen; `null` follows today. */
  @state() private date: ISODate | null = null;

  /** Bumped when a request settles, to re-render. */
  @state() private loads = 0;

  private readonly dayModels = new Map<ISODate, DayModel>();
  private readonly dayStates = new Map<ISODate, LoadState>();
  private readonly rangeModels = new Map<number, RangeModel>();
  private readonly rangeStates = new Map<number, LoadState>();
  /** The activity section the cached ranges were fetched against. */
  private rangeSource?: ActivitySummary;
  private lastDay: DayModel | null = null;
  private lastRange: RangeModel | null = null;

  // ---- Config -------------------------------------------------------------

  protected override defaults(): Partial<ActivityCardConfig> {
    return { ...ACTIVITY_DEFAULTS };
  }

  protected override validateConfig(config: ActivityCardConfig): void {
    const { view, show_view_toggle, rows, days, show_sun } = config;
    if (view !== "day" && view !== "week") throw new CardConfigError("view must be day or week");
    if (typeof show_view_toggle !== "boolean") throw new CardConfigError("show_view_toggle must be true or false");
    if (typeof show_sun !== "boolean") throw new CardConfigError("show_sun must be true or false");
    if (typeof rows !== "number" || !Number.isInteger(rows) || rows < 0 || rows > ROWS_MAX) {
      throw new CardConfigError(`rows must be a whole number from 0 to ${ROWS_MAX}`);
    }
    if (!(DAY_OPTIONS as readonly unknown[]).includes(days)) throw new CardConfigError("days must be 7, 14 or 30");
  }

  override setConfig(config: unknown): void {
    const previous = this.config?.view;
    super.setConfig(config);
    const view = this.config?.view ?? "day";
    if (view !== previous) this.view = view;
  }

  override getCardSize(): number {
    if (this.view === "week") return 5;
    const rows = this.config?.rows ?? ACTIVITY_DEFAULTS.rows;
    return 3 + Math.ceil((rows * 36) / 50);
  }

  // ---- Data ---------------------------------------------------------------

  private get days(): number {
    return this.config?.days ?? ACTIVITY_DEFAULTS.days;
  }

  private today(snapshot: Snapshot): ISODate {
    return snapshot.summary.date;
  }

  /** The date on screen; past dates only, anything else is today. */
  private selectedDate(snapshot: Snapshot): ISODate {
    const today = this.today(snapshot);
    return this.date && this.date < today ? this.date : today;
  }

  private entryArgs(): { entry_id?: string } {
    const id = this.snapshot?.entry.entry_id ?? this.config?.entry_id;
    return id ? { entry_id: id } : {};
  }

  private loadDay(date: ISODate, today: ISODate): void {
    const hass = this.hass;
    if (!hass || this.dayStates.get(date) === "loading") return;
    this.dayStates.set(date, "loading");
    cachedCommand(
      hass,
      { type: "birdnet_go/activity/day", date, ...this.entryArgs() },
      date < today ? PAST_TTL_MS : TODAY_TTL_MS,
    ).then(
      (res) => {
        this.dayModels.set(date, dayFromResponse(res));
        this.dayStates.delete(date);
        this.loads++;
      },
      (err: unknown) => {
        console.warn("BirdNET-Go activity card: could not load", date, err);
        this.dayStates.set(date, "error");
        this.loads++;
      },
    );
  }

  private loadRange(days: number): void {
    const hass = this.hass;
    if (!hass || this.rangeStates.get(days) === "loading") return;
    this.rangeStates.set(days, "loading");
    cachedCommand(hass, { type: "birdnet_go/activity/range", days, ...this.entryArgs() }).then(
      (res) => {
        this.rangeModels.set(days, rangeFromDays(res.days));
        this.rangeStates.delete(days);
        this.loads++;
      },
      (err: unknown) => {
        console.warn("BirdNET-Go activity card: could not load", days, "days", err);
        this.rangeStates.set(days, "error");
        this.loads++;
      },
    );
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const snapshot = this.snapshot;
    if (!snapshot || this.viewState === "error") return;
    if (this.view === "day") {
      const date = this.selectedDate(snapshot);
      if (date !== this.today(snapshot) && !this.dayModels.has(date) && !this.dayStates.has(date)) {
        this.loadDay(date, this.today(snapshot));
      }
    } else if (this.days !== 7) {
      // A new activity section means new detections: refresh in place.
      if (this.rangeSource && this.rangeSource !== snapshot.activity && this.rangeModels.has(this.days)) {
        this.rangeModels.delete(this.days);
        this.rangeStates.delete(this.days);
        const keep = this.lastRange;
        this.loadRange(this.days);
        this.lastRange = keep;
      }
      this.rangeSource = snapshot.activity;
      if (!this.rangeModels.has(this.days) && !this.rangeStates.has(this.days)) this.loadRange(this.days);
    }
  }

  private currentDay(snapshot: Snapshot): { model: DayModel | null; state?: LoadState } {
    const date = this.selectedDate(snapshot);
    if (date === this.today(snapshot)) return { model: dayFromSnapshot(snapshot) };
    return { model: this.dayModels.get(date) ?? null, state: this.dayStates.get(date) };
  }

  private currentRange(snapshot: Snapshot): { model: RangeModel | null; state?: LoadState } {
    if (this.days === 7) return { model: rangeFromDays(snapshot.activity.days) };
    const model = this.rangeModels.get(this.days) ?? null;
    // A refresh in progress keeps showing the previous answer, undimmed.
    if (!model && this.rangeStates.get(this.days) === "loading" && this.lastRange?.days.length === this.days) {
      return { model: this.lastRange };
    }
    return { model, state: model ? undefined : this.rangeStates.get(this.days) };
  }

  protected override isEmpty(snapshot: Snapshot): boolean {
    if (this.view === "day") {
      const { model } = this.currentDay(snapshot);
      return Boolean(model && isDayEmpty(model));
    }
    const { model } = this.currentRange(snapshot);
    return Boolean(model && isRangeEmpty(model));
  }

  // ---- Actions --------------------------------------------------------------

  private setView(view: ActivityView): void {
    this.view = view;
  }

  private step(by: number): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const today = this.today(snapshot);
    const next = addDays(this.selectedDate(snapshot), by);
    this.date = next >= today ? null : next;
  }

  private readonly onSpeciesSelect = (ev: CustomEvent<SpeciesSelectDetail>): void => {
    showSpeciesDialog(this, {
      entryId: this.snapshot?.entry.entry_id ?? this.config?.entry_id,
      scientificName: ev.detail.scientificName,
    });
  };

  private readonly onDaySelect = (ev: CustomEvent<DaySelectDetail>): void => {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    this.date = ev.detail.date >= this.today(snapshot) ? null : ev.detail.date;
    this.view = "day";
  };

  private retryDay(date: ISODate): void {
    this.dayStates.delete(date);
    this.loads++;
  }

  private retryRange(): void {
    this.rangeStates.delete(this.days);
    this.loads++;
  }

  // ---- Text -----------------------------------------------------------------

  private monthDay(date: ISODate): string {
    try {
      return new Intl.DateTimeFormat(languageOf(this.hass), { month: "long", day: "numeric", timeZone: "UTC" }).format(
        new Date(`${date}T00:00:00Z`),
      );
    } catch {
      return date;
    }
  }

  /** "Today, December 26", "Yesterday, December 25", "Wednesday, December 23". */
  dateLabel(date: ISODate, today: ISODate): string {
    switch (relativeDay(date, today)) {
      case "today":
        return this.localize("card.activity.today_date", { date: this.monthDay(date) });
      case "yesterday":
        return this.localize("card.activity.yesterday_date", { date: this.monthDay(date) });
      default:
        return formatIsoDate(date, this.hass, "long");
    }
  }

  // ---- Rendering --------------------------------------------------------------

  private renderToggle(): TemplateResult | typeof nothing {
    if (!this.config?.show_view_toggle) return nothing;
    return html`<bn-segmented
      .hass=${this.hass}
      .label=${this.localize("card.activity.view_label")}
      .options=${[
        { value: "day", label: this.localize("card.activity.view_day") },
        { value: "week", label: this.localize("card.activity.view_week") },
      ]}
      .value=${this.view}
      @value-changed=${(ev: CustomEvent<{ value: ActivityView }>) => this.setView(ev.detail.value)}
    ></bn-segmented>`;
  }

  protected override renderHeaderActions(): TemplateResult | typeof nothing {
    return this.renderToggle();
  }

  protected override renderSkeleton(): TemplateResult {
    const week = this.view === "week";
    const rows = this.config?.rows ?? ACTIVITY_DEFAULTS.rows;
    return html`
      <div class="bn-block sk-subhead"></div>
      ${week
        ? html`<div class="bn-block sk-week"></div>`
        : html`<div class="bn-block sk-strip"></div>
            ${Array.from({ length: rows }, () => html`<div class="bn-block sk-row"></div>`)}`}
    `;
  }

  protected override renderEmpty(snapshot: Snapshot): TemplateResult {
    return this.renderContent(snapshot);
  }

  protected renderContent(snapshot: Snapshot): TemplateResult {
    const untitled = this.config?.title === "";
    return html`<div class="activity">
      ${untitled && this.config?.show_view_toggle ? html`<div class="toggle-row">${this.renderToggle()}</div>` : nothing}
      ${this.view === "week" ? this.renderWeek(snapshot) : this.renderDay(snapshot)}
    </div>`;
  }

  private renderDay(snapshot: Snapshot): TemplateResult {
    const config = this.config;
    const today = this.today(snapshot);
    const date = this.selectedDate(snapshot);
    const isToday = date === today;
    const { model, state } = this.currentDay(snapshot);
    if (model) this.lastDay = model;
    const shown = model ?? (state === "loading" ? this.lastDay : null);
    const label = this.dateLabel(date, today);
    const longDate = formatIsoDate(date, this.hass, "long");

    let chart: TemplateResult;
    if (!model && state === "error") {
      chart = html`<bn-state class="chart-error" kind="error" .hass=${this.hass} .heading=${this.localize("card.activity.load_failed_day")}>
        <button class="bn-button" type="button" @click=${() => this.retryDay(date)}>
          ${this.localize("card.activity.retry")}
        </button>
      </bn-state>`;
    } else if (shown) {
      chart = html`<birdnet-go-activity-day-chart
        .hass=${this.hass}
        .day=${shown}
        .dayLabel=${isToday ? this.localize("card.activity.today").toLowerCase() : longDate}
        .rows=${config?.rows ?? ACTIVITY_DEFAULTS.rows}
        .showSun=${config?.show_sun ?? true}
        .emptyHeading=${isToday
          ? this.localize("card.activity.empty_today")
          : this.localize("card.activity.empty_day", { date: longDate })}
        .emptyMessage=${isToday
          ? this.localize("card.activity.empty_today_message")
          : this.localize("card.activity.empty_day_message")}
        @species-select=${this.onSpeciesSelect}
      ></birdnet-go-activity-day-chart>`;
    } else {
      chart = html`<div class="bn-block sk-strip"></div>`;
    }

    return html`
      <div class="subhead">
        <div class="stepper">
          <button
            class="step"
            type="button"
            aria-label=${this.localize("card.activity.previous_day")}
            @click=${() => this.step(-1)}
          >
            ${icon(mdiChevronLeft)}
          </button>
          <span class="date" aria-live="polite">${label}</span>
          <button
            class="step"
            type="button"
            aria-label=${this.localize("card.activity.next_day")}
            ?disabled=${isToday}
            @click=${() => this.step(1)}
          >
            ${icon(mdiChevronRight)}
          </button>
        </div>
        ${model ? html`<span class="total">${detectionCount(model.total, this.hass)}</span>` : nothing}
      </div>
      <div class="chart" ?data-loading=${!model && state === "loading"} aria-busy=${!model && state === "loading" ? "true" : "false"}>
        ${chart}
      </div>
    `;
  }

  private renderWeek(snapshot: Snapshot): TemplateResult {
    const days = this.days;
    const { model, state } = this.currentRange(snapshot);
    if (model) this.lastRange = model;
    const shown = model ?? (state === "loading" ? this.lastRange : null);

    let chart: TemplateResult;
    if (!model && state === "error") {
      chart = html`<bn-state class="chart-error" kind="error" .hass=${this.hass} .heading=${this.localize("card.activity.load_failed_range")}>
        <button class="bn-button" type="button" @click=${() => this.retryRange()}>
          ${this.localize("card.activity.retry")}
        </button>
      </bn-state>`;
    } else if (shown) {
      chart = html`<birdnet-go-activity-week-chart
        .hass=${this.hass}
        .range=${shown}
        .today=${this.today(snapshot)}
        .emptyHeading=${this.localize("card.activity.empty_week", { days })}
        .emptyMessage=${this.localize("card.activity.empty_week_message")}
        @day-select=${this.onDaySelect}
      ></birdnet-go-activity-week-chart>`;
    } else {
      chart = html`<div class="bn-block sk-week"></div>`;
    }

    return html`
      <div class="subhead week">
        <span class="range-label">${this.localize("card.activity.last_days", { days })}</span>
        ${model ? html`<span class="total">${detectionCount(model.total, this.hass)}</span>` : nothing}
      </div>
      <div class="chart" ?data-loading=${!model && state === "loading"} aria-busy=${!model && state === "loading" ? "true" : "false"}>
        ${chart}
      </div>
    `;
  }
}
