/**
 * The parts of Home Assistant's frontend objects that the cards use.
 *
 * Home Assistant does not publish these types as a package, so this file
 * declares the subset the cards rely on. Every field here exists in Home
 * Assistant 2025.2 and later. Keep it small: add a field when a card needs it.
 */

/** A message Home Assistant's WebSocket accepts: `{ type, ...fields }`. */
export interface HassMessage {
  type: string;
  [key: string]: unknown;
}

export interface SubscribeMessageOptions {
  /** Re-send the subscribe message after Home Assistant reconnects. Default true. */
  resubscribe?: boolean;
}

/** home-assistant-js-websocket's `Connection`, reduced to what the cards call. */
export interface HassConnection {
  /**
   * Subscribe to a command that streams events. Resolves with the
   * unsubscribe function once Home Assistant answered the command with a
   * result; rejects with `{ code, message }` when it failed.
   */
  subscribeMessage<T>(
    callback: (event: T) => void,
    message: HassMessage,
    options?: SubscribeMessageOptions,
  ): Promise<() => Promise<void>>;
  sendMessagePromise<T>(message: HassMessage): Promise<T>;
  addEventListener?(event: "ready" | "disconnected", listener: () => void): void;
  removeEventListener?(event: "ready" | "disconnected", listener: () => void): void;
}

export type NumberFormat =
  | "language"
  | "system"
  | "comma_decimal"
  | "decimal_comma"
  | "space_comma"
  | "none";

export type TimeFormat = "language" | "system" | "12" | "24";

export type TimeZoneSetting = "local" | "server";

export interface FrontendLocaleData {
  language: string;
  number_format: NumberFormat;
  time_format: TimeFormat;
  time_zone: TimeZoneSetting;
  date_format?: string;
  first_weekday?: string;
}

export interface HassEntityRegistryDisplayEntry {
  entity_id: string;
  device_id?: string;
  platform?: string;
  translation_key?: string;
  hidden?: boolean;
  entity_category?: "config" | "diagnostic";
}

export interface HassUser {
  id: string;
  name: string;
  is_admin: boolean;
  is_owner: boolean;
}

export interface HassThemes {
  darkMode: boolean;
  theme: string;
}

export interface HassConfig {
  time_zone: string;
  language?: string;
}

export interface HomeAssistant {
  connection: HassConnection;
  /** Shorthand for `connection.sendMessagePromise`. */
  callWS<T>(message: HassMessage): Promise<T>;
  locale: FrontendLocaleData;
  language: string;
  config: HassConfig;
  themes: HassThemes;
  user?: HassUser;
  /** Entity registry display entries, keyed by entity id. */
  entities: Record<string, HassEntityRegistryDisplayEntry>;
  /** Fetch a Home Assistant URL with the user's bearer token. */
  fetchWithAuth?(path: string, init?: RequestInit): Promise<Response>;
  hassUrl?(path?: string): string;
}

/** What Lovelace expects from a card element. */
export interface LovelaceCard extends HTMLElement {
  hass?: HomeAssistant;
  editMode?: boolean;
  preview?: boolean;
  setConfig(config: unknown): void;
  getCardSize(): number | Promise<number>;
  getGridOptions?(): LovelaceGridOptions;
}

export interface LovelaceGridOptions {
  columns?: number | "full";
  rows?: number | "auto";
  min_columns?: number;
  max_columns?: number;
  min_rows?: number;
  max_rows?: number;
}

export interface LovelaceCardEditor extends HTMLElement {
  hass?: HomeAssistant;
  setConfig(config: unknown): void;
}

/** One entry of `window.customCards`, read by the card picker. */
export interface CustomCardEntry {
  type: string;
  name: string;
  description?: string;
  preview?: boolean;
  documentationURL?: string;
}

/**
 * A field of an `ha-form` schema. The cards use selector fields, a grid of
 * them, and expandable groups.
 */
export type HaFormSchema =
  | {
      name: string;
      selector: Record<string, unknown>;
      required?: boolean;
      default?: unknown;
      disabled?: boolean;
    }
  | {
      type: "grid";
      name: string;
      schema: readonly HaFormSchema[];
      column_min_width?: string;
    }
  | {
      type: "expandable";
      name: string;
      title?: string;
      icon?: string;
      flatten?: boolean;
      schema: readonly HaFormSchema[];
    };

declare global {
  interface Window {
    customCards?: CustomCardEntry[];
    loadCardHelpers?: () => Promise<{
      createCardElement(config: Record<string, unknown>): LovelaceCard;
    }>;
  }
}
