/**
 * `BirdnetGoBaseCard`: what every card shares (architecture.md §15.5, §17.6).
 *
 * - `setConfig` with shared validation, defaults and a per-card hook;
 * - the `hass` property, the store subscription and its teardown;
 * - the state machine of §17.6 (loading, ready, empty, offline,
 *   reconnecting, error, guest), so a card writes only `renderContent`,
 *   and optionally its own skeleton, empty line and header actions;
 * - the `ha-card` wrapper, the heading, and the `bn` size container that
 *   container queries measure.
 *
 * A card subclass looks like:
 *
 *   class MyCard extends BirdnetGoBaseCard<SpeciesCardConfig> {
 *     protected readonly cardKey = "species";
 *     protected override defaults() { return { rows: 8 }; }
 *     protected override isEmpty(s: Snapshot) { return s.species_today.length === 0; }
 *     protected renderContent(s: Snapshot) { return html`...`; }
 *   }
 */
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import { getStore, type EntryStore, type StoreOptions, type StoreState } from "../data/store";
import { setMediaHass } from "../data/media";
import { localize, type LocalizeVars } from "../localize/localize";
import { sharedStyles } from "../styles/shared";
import { tokens } from "../styles/tokens";
import type { BaseCardConfig, CardKey, Snapshot, WsError } from "../types/contract";
import type { HomeAssistant, LovelaceCard, LovelaceGridOptions } from "../types/ha";
import { navigate } from "../util/dom";
import { icon, mdiAlert, mdiAlertCircleOutline } from "../util/icons";
import { RelativeTimeController, formatRelative } from "../util/time";

/** The state the card is rendering, derived from the store state (§17.6). */
export type CardViewState =
  | "loading"
  | "ready"
  | "empty"
  | "offline"
  | "reconnecting"
  | "error";

export const INTEGRATION_PATH = "/config/integrations/integration/birdnet_go";

/** Thrown by `setConfig` with a message Lovelace shows in its error card. */
export class CardConfigError extends Error {}

export abstract class BirdnetGoBaseCard<C extends BaseCardConfig = BaseCardConfig>
  extends LitElement
  implements LovelaceCard
{
  static override styles = [tokens, ...sharedStyles];

  @property({ attribute: false }) hass?: HomeAssistant;

  /** Set by Lovelace while the dashboard is being edited. */
  @property({ type: Boolean }) editMode = false;

  /** Set by Lovelace in the card picker and the editor preview. */
  @property({ type: Boolean }) preview = false;

  @state() protected config?: C;

  @state() protected storeState?: StoreState;

  /** The short card name: `detection`, `species`, ... */
  protected abstract readonly cardKey: CardKey;

  private store?: EntryStore;
  private storeKey?: string;
  private unsubscribeStore?: () => void;

  constructor() {
    super();
    new RelativeTimeController(this);
  }

  // ---- Hooks for subclasses ---------------------------------------------

  /** Defaults merged under the user's config. */
  protected defaults(): Partial<C> {
    return {};
  }

  /**
   * Card-specific validation. Throw `CardConfigError` with a readable message
   * for a wrong value; unknown keys must be ignored (§16).
   */
  protected validateConfig(_config: C): void {}

  /** Which optional subscription streams this card needs. */
  protected storeOptions(): StoreOptions {
    return {};
  }

  /** Whether the card's data is empty, so the empty line shows. */
  protected isEmpty(_snapshot: Snapshot): boolean {
    return false;
  }

  /** The loaded layout. */
  protected abstract renderContent(snapshot: Snapshot): TemplateResult | typeof nothing;

  /** Blocks with the same heights as the loaded layout. */
  protected renderSkeleton(): TemplateResult {
    return html`
      <div class="bn-block tall"></div>
      <div class="bn-block medium"></div>
      <div class="bn-block short"></div>
    `;
  }

  /** The one line shown in the data area when the card's data is empty. */
  protected renderEmpty(_snapshot: Snapshot): TemplateResult {
    return html`<p class="bn-empty">${this.localize("state.empty")}</p>`;
  }

  /** Controls beside the heading (toggles). Shown in every state but error. */
  protected renderHeaderActions(_snapshot: Snapshot | null): TemplateResult | typeof nothing {
    return nothing;
  }

  /** Default heading; `title: ""` in the config hides it. */
  protected defaultTitle(): string {
    return this.localize(`cards.${this.cardKey}.title`);
  }

  // ---- Helpers for subclasses -------------------------------------------

  protected localize(key: string, vars?: LocalizeVars): string {
    return localize(this.hass, key, vars);
  }

  protected get snapshot(): Snapshot | null {
    return this.storeState?.snapshot ?? null;
  }

  /** Guest mode: no source names are known (§3.1). */
  protected get isGuest(): boolean {
    return this.snapshot?.entry.access_mode === "guest";
  }

  /** Controls that need the server are disabled in these states. */
  protected get isStale(): boolean {
    const view = this.viewState;
    return view === "offline" || view === "reconnecting";
  }

  /** The store, for cards that need levels, pending or `retry()`. */
  protected get entryStore(): EntryStore | undefined {
    return this.store;
  }

  get viewState(): CardViewState {
    const s = this.storeState;
    if (!s) return "loading";
    if (s.status === "error") return "error";
    if (!s.snapshot) return "loading";
    if (s.status === "reconnecting") return "reconnecting";
    if (!s.snapshot.server.online) return "offline";
    return this.isEmpty(s.snapshot) ? "empty" : "ready";
  }

  // ---- Lovelace API -------------------------------------------------------

  setConfig(config: unknown): void {
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new CardConfigError("Invalid configuration");
    }
    const raw = config as Record<string, unknown>;
    if (raw.entry_id !== undefined && typeof raw.entry_id !== "string") {
      throw new CardConfigError("entry_id must be a string");
    }
    if (raw.title !== undefined && raw.title !== null && typeof raw.title !== "string") {
      throw new CardConfigError("title must be a string");
    }
    const merged = { ...this.defaults(), ...(raw as Partial<C>) } as C;
    this.validateConfig(merged);
    this.config = merged;
  }

  getCardSize(): number {
    return 3;
  }

  getGridOptions(): LovelaceGridOptions {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  // ---- Lifecycle ----------------------------------------------------------

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncStore();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.detachStore();
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has("hass")) setMediaHass(this.hass);
    if (changed.has("hass") || changed.has("config")) this.syncStore();
  }

  /** Subscribe to the right store, or move to a new one when hass/entry changed. */
  private syncStore(): void {
    if (!this.isConnected || !this.hass || !this.config) return;
    const entryId = this.config.entry_id || undefined;
    const store = getStore(this.hass, entryId);
    const key = JSON.stringify(this.storeOptions());
    if (store === this.store && key === this.storeKey && this.unsubscribeStore) return;
    this.detachStore();
    this.store = store;
    this.storeKey = key;
    this.unsubscribeStore = store.subscribe((s) => {
      this.storeState = s;
    }, this.storeOptions());
  }

  private detachStore(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
  }

  // ---- Rendering ----------------------------------------------------------

  protected override render(): TemplateResult | typeof nothing {
    if (!this.config) return nothing;
    const view = this.viewState;
    const snapshot = this.snapshot;
    const title = this.config.title ?? this.defaultTitle();
    return html`
      <ha-card>
        <div class="bn-container" data-state=${view}>
          ${title
            ? html`<div class="bn-header">
                <h2 class="bn-title">${title}</h2>
                ${view === "error" ? nothing : this.renderHeaderActions(snapshot)}
              </div>`
            : nothing}
          ${this.renderBody(view, snapshot)}
        </div>
      </ha-card>
    `;
  }

  private renderBody(view: CardViewState, snapshot: Snapshot | null): TemplateResult {
    switch (view) {
      case "error":
        return html`<div class="bn-content">${this.renderError(this.storeState?.error ?? null)}</div>`;
      case "loading":
        return html`<div class="bn-content bn-skeleton" aria-busy="true" aria-live="polite">
          <span class="bn-sr-only">${this.localize("state.loading")}</span>
          ${this.renderSkeleton()}
        </div>`;
      case "offline":
      case "reconnecting": {
        const s = snapshot as Snapshot;
        const headline = this.localize(view === "offline" ? "state.offline" : "state.reconnecting");
        const lastUpdate = s.server.last_update;
        return html`
          <div class="bn-notice" role="status">
            ${icon(mdiAlert)}
            <div class="bn-notice-text">
              <span>${headline}</span>
              ${lastUpdate
                ? html`<span class="bn-secondary">
                    ${this.localize("state.last_update", {
                      time: formatRelative(lastUpdate, this.hass),
                    })}
                  </span>`
                : nothing}
            </div>
          </div>
          <div class="bn-content bn-stale" inert>
            ${this.isEmpty(s) ? this.renderEmpty(s) : this.renderContent(s)}
          </div>
        `;
      }
      case "empty":
        return html`<div class="bn-content">${this.renderEmpty(snapshot as Snapshot)}</div>`;
      default:
        return html`<div class="bn-content">${this.renderContent(snapshot as Snapshot)}</div>`;
    }
  }

  /** Error copy and action by code (§17.6). Raw text goes to the console only. */
  protected renderError(error: WsError | null): TemplateResult {
    const code = String(error?.code ?? "unknown_error");
    let messageKey = "error.generic";
    let action: TemplateResult | typeof nothing = nothing;

    const openIntegration = this.hass?.user?.is_admin
      ? html`<a
          class="bn-button"
          href=${INTEGRATION_PATH}
          @click=${(ev: Event) => {
            ev.preventDefault();
            navigate(INTEGRATION_PATH);
          }}
          >${this.localize("error.action_open_integration")}</a
        >`
      : nothing;

    switch (code) {
      case "not_found":
      case "entry_required":
        messageKey = `error.${code}`;
        // In edit mode Lovelace opens the editor when the card is clicked.
        action = this.editMode
          ? html`<button class="bn-button" type="button">${this.localize("error.action_edit")}</button>`
          : nothing;
        break;
      case "not_loaded":
        messageKey = "error.not_loaded";
        action = openIntegration;
        break;
      case "unknown_command":
        messageKey = "error.unknown_command";
        action = openIntegration;
        break;
      default:
        action = html`<button class="bn-button" type="button" @click=${() => this.store?.retry()}>
          ${this.localize("error.action_retry")}
        </button>`;
    }
    return html`
      <div class="bn-message" role="alert">
        ${icon(mdiAlertCircleOutline)}
        <p>${this.localize(messageKey)}</p>
        ${action}
      </div>
    `;
  }

  protected override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has("storeState") && this.storeState?.status === "error" && this.storeState.error) {
      const prev = changed.get("storeState") as StoreState | undefined;
      if (prev?.error !== this.storeState.error) {
        console.warn(
          `BirdNET-Go ${this.cardKey} card:`,
          this.storeState.error.code,
          this.storeState.error.message,
        );
      }
    }
  }
}
