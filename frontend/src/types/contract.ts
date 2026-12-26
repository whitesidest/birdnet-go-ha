/**
 * The contract between the BirdNET-Go integration (Python) and its Lovelace
 * cards (TypeScript): WebSocket commands, the subscription, media paths and
 * card configuration.
 *
 * Source of truth: docs/architecture.md, sections 10 (WebSocket API),
 * 11 (media proxy) and 16 (card configuration). The backend implements these
 * shapes in custom_components/birdnet_go/websocket_api.py. Change this file,
 * the backend and the document in the same pull request.
 *
 * Types only. This module has no runtime output; import it with `import type`.
 *
 * Conventions
 * - Every key listed is always present. Missing data is `null`, never an
 *   omitted key, unless the key is marked optional with `?` (requests and
 *   card configuration only).
 * - Field names are snake_case, as Home Assistant's WebSocket API uses.
 * - Confidence is a fraction from 0 to 1. Percentages end in `_percent`.
 */

// ---------------------------------------------------------------------------
// Scalars
// ---------------------------------------------------------------------------

/** WebSocket command namespace and integration domain. */
export type Domain = "birdnet_go";

/** RFC 3339 timestamp with a UTC offset, e.g. `2026-12-26T09:42:58-08:00`. */
export type ISODateTime = string;

/** Calendar date in the BirdNET-Go server's time zone, `YYYY-MM-DD`. */
export type ISODate = string;

/** Home Assistant config entry id of one BirdNET-Go server. */
export type EntryId = string;

/**
 * Stable key of an audio source: the slug of its display name, e.g.
 * `front_yard`. The same key appears in entity unique ids.
 */
export type SourceKey = string;

/**
 * An unsigned Home Assistant path to proxied media, e.g.
 * `/api/birdnet_go/<entry_id>/media/spectrogram/85001`. An `<img>` or
 * `<audio>` element cannot load it as is: exchange it for a signed URL with
 * `birdnet_go/media/sign`. Treat the string as opaque.
 */
export type MediaPath = string;

/**
 * How the integration reaches the server.
 * - `open`: no credentials needed (security off, or Home Assistant is inside
 *   the server's subnet bypass).
 * - `password`: signed in with the stored password.
 * - `guest`: the server allows anonymous reads and no password is stored.
 *   Sources are unknown: `sources` is empty and `Detection.source` is `null`.
 */
export type AccessMode = "open" | "password" | "guest";

/** Review state set in BirdNET-Go. `null` when the server did not say. */
export type Verification = "unverified" | "correct" | "false_positive";

/**
 * Kind of audio source. Sound cards are `audio_card`. Other values may appear
 * on newer servers; render them as a generic source.
 */
export type SourceType =
  | "rtsp"
  | "http"
  | "hls"
  | "rtmp"
  | "udp"
  | "audio_card"
  | "file"
  | "unknown"
  | (string & {});

// ---------------------------------------------------------------------------
// Shared objects
// ---------------------------------------------------------------------------

/** Photo credit, known only for species seen on the live stream. */
export interface ImageCredit {
  author: string | null;
  license: string | null;
  license_url: string | null;
  provider: string | null;
}

export interface Species {
  scientific_name: string;
  common_name: string;
  /** eBird species code, e.g. `amecro`. */
  species_code: string | null;
  /**
   * Species photo through the media proxy; `null` when the scientific name is
   * one the proxy refuses (§11.1), so there is nothing to load.
   */
  image: MediaPath | null;
  image_credit: ImageCredit | null;
}

export interface SourceRef {
  key: SourceKey;
  name: string;
}

export interface DetectionMedia {
  /** `null` when the detection has no audio clip. */
  spectrogram: MediaPath | null;
  /** `null` when the detection has no audio clip. */
  audio: MediaPath | null;
}

export interface Detection {
  id: number;
  /** When the bird was heard (not when the event was delivered). */
  detected_at: ISODateTime;
  begin_time: ISODateTime | null;
  end_time: ISODateTime | null;
  species: Species;
  /** 0 to 1. */
  confidence: number;
  /** `null` in guest mode, or when the server named no source. */
  source: SourceRef | null;
  verified: Verification | null;
  locked: boolean;
  /** True on detections made on the day the species was first ever heard. */
  is_new_species: boolean;
  /** `null` means unknown or zero, never "not new". */
  days_since_first_seen: number | null;
  media: DetectionMedia;
}

/** A detection BirdNET-Go is still deciding on ("currently hearing"). */
export interface PendingDetection {
  species: Species;
  source: SourceRef | null;
  status: "active" | "approved" | "rejected" | (string & {});
  first_detected: ISODateTime;
  last_updated: ISODateTime;
  hit_count: number;
}

/** Sun times for one date, as local wall-clock minutes after midnight. */
export interface SunTimes {
  date: ISODate;
  civil_dawn: number;
  sunrise: number;
  sunset: number;
  civil_dusk: number;
}

export interface DailyCount {
  date: ISODate;
  count: number;
}

/** One row of a species list, for a day or for a date range. */
export interface SpeciesStats {
  species: Species;
  /** Detections in the period. */
  count: number;
  /** 0 to 1. */
  max_confidence: number | null;
  /** 0 to 1. `null` for single-day periods. */
  avg_confidence: number | null;
  /** First detection inside the period. */
  first_heard: ISODateTime | null;
  /** Latest detection inside the period. */
  last_heard: ISODateTime | null;
  /**
   * Detections per local hour, 24 numbers (index 0 is 00:00 to 00:59).
   * `null` for periods longer than one day.
   */
  hourly_counts: number[] | null;
  /** First detection ever, across all time. `null` when unknown. */
  first_seen: ISODateTime | null;
  /**
   * The species was first ever heard inside this period. For the `all`
   * period: within the last 7 days.
   */
  is_new: boolean;
}

// ---------------------------------------------------------------------------
// Subscription state
// ---------------------------------------------------------------------------

export interface EntryInfo {
  entry_id: EntryId;
  /** Config entry title, also the hub device name. */
  title: string;
  access_mode: AccessMode;
  /** Device registry id of the hub device. */
  device_id: string | null;
}

export type ServerErrorCode =
  | "cannot_connect"
  | "timeout"
  | "auth_failed"
  | "server_error";

export interface ServerError {
  code: ServerErrorCode;
  /** English, for logs and tooltips. Cards localise from `code`. */
  message: string;
}

export interface ServerStatus {
  /** The last poll succeeded and the server reported itself healthy. */
  online: boolean;
  /** The live detection stream is connected. */
  stream_connected: boolean;
  /** `null` when audio levels are switched off in the options. */
  audio_stream_connected: boolean | null;
  version: string | null;
  build_date: ISODateTime | null;
  database_status: string | null;
  /** When BirdNET-Go started. Format the uptime from this. */
  started_at: ISODateTime | null;
  cpu_percent: number | null;
  memory_percent: number | null;
  disk_used_percent: number | null;
  disk_free_gb: number | null;
  disk_total_gb: number | null;
  /** The last successful poll. */
  last_update: ISODateTime | null;
  /** Why the server is offline. `null` while online. */
  error: ServerError | null;
}

export interface TopSpecies {
  species: Species;
  count: number;
}

export interface NewSpecies {
  species: Species;
  first_seen: ISODateTime;
}

export interface Summary {
  /** The server's current date; "today" everywhere in this contract. */
  date: ISODate;
  detections_today: number;
  species_today: number;
  /** Last 7 days including today. */
  detections_week: number | null;
  species_week: number | null;
  /** Distinct species ever recorded. */
  species_total: number | null;
  /** Species first ever heard today. */
  new_species_today: Species[];
  top_species_today: TopSpecies | null;
  /** The most recent first-ever species, whenever it was. */
  last_new_species: NewSpecies | null;
}

export interface ActivitySummary {
  /** The last 7 days, oldest first, ending today. Days with no data are 0. */
  days: DailyCount[];
  /** Detections per local hour today, 24 numbers. */
  hourly_today: number[];
  /** `null` when the server cannot compute sun times. */
  sun: SunTimes | null;
}

export interface SourceState {
  key: SourceKey;
  name: string;
  type: SourceType;
  /** Device registry id of the source device. */
  device_id: string | null;
  /** The server currently lists this source. */
  present: boolean;
  /** A detection arrived within the last 30 minutes. */
  active: boolean;
  last_detection: Detection | null;
  detections_today: number | null;
  /** Peak level 0 to 100 over the last entity update window. */
  level: number | null;
  clipping: boolean | null;
}

/** Complete state for one server. Each top-level key is one "section". */
export interface Snapshot {
  entry: EntryInfo;
  server: ServerStatus;
  summary: Summary;
  /** The newest detection. */
  latest: Detection | null;
  /** Newest first, at most 20, `latest` included. */
  recent: Detection[];
  /** Species heard today, most detections first. `hourly_counts` is set. */
  species_today: SpeciesStats[];
  activity: ActivitySummary;
  /** Empty in guest mode. Sorted by name. Excluded sources are left out. */
  sources: SourceState[];
}

export interface AudioLevel {
  /** Peak 0 to 100 since the previous `levels` event. */
  level: number;
  clipping: boolean;
}

/** First event of every subscription. */
export interface SnapshotEvent {
  type: "snapshot";
  snapshot: Snapshot;
}

/**
 * Sections that changed. Replace each listed top-level key of the stored
 * snapshot wholesale: `state = { ...state, ...changes }`. Never deep-merge.
 */
export interface UpdateEvent {
  type: "update";
  changes: Partial<Snapshot>;
}

/** Live meters, about twice a second. Only with `levels: true`. */
export interface LevelsEvent {
  type: "levels";
  levels: Record<SourceKey, AudioLevel>;
}

/**
 * The full list of in-progress detections. Only with `pending: true`. Sent
 * each time BirdNET-Go publishes the list, and once right after the snapshot
 * when the list is not empty.
 */
export interface PendingEvent {
  type: "pending";
  pending: PendingDetection[];
}

/**
 * Last event of a subscription: its config entry was unloaded (reload,
 * options change, disable) or removed. After `unloaded`, subscribe again with
 * backoff; the new subscription starts with a fresh snapshot.
 */
export interface ClosedEvent {
  type: "closed";
  reason: "unloaded" | "removed";
}

export type SubscriptionEvent =
  | SnapshotEvent
  | UpdateEvent
  | LevelsEvent
  | PendingEvent
  | ClosedEvent;

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * Every command accepts `entry_id`. It may be left out when exactly one
 * BirdNET-Go entry is loaded; otherwise the command fails with
 * `entry_required`.
 */
interface EntryScoped {
  entry_id?: EntryId;
}

// birdnet_go/entries ---------------------------------------------------------

export interface EntriesRequest {
  type: "birdnet_go/entries";
}

export interface EntrySummary {
  entry_id: EntryId;
  title: string;
  /** False while the entry is disabled, failing setup or reloading. */
  loaded: boolean;
  /** `null` while not loaded. */
  access_mode: AccessMode | null;
  version: string | null;
}

export interface EntriesResponse {
  entries: EntrySummary[];
}

// birdnet_go/subscribe -------------------------------------------------------

export interface SubscribeRequest extends EntryScoped {
  type: "birdnet_go/subscribe";
  /** Also send `levels` events. Default false. */
  levels?: boolean;
  /** Also send `pending` events. Default false. */
  pending?: boolean;
}

// birdnet_go/species ---------------------------------------------------------

export type SpeciesPeriod = "today" | "week" | "all";

export interface SpeciesRequest extends EntryScoped {
  type: "birdnet_go/species";
  /** Default `today`. Ignored when `start_date` is given. */
  period?: SpeciesPeriod;
  /** Inclusive. Give both or neither. */
  start_date?: ISODate;
  end_date?: ISODate;
  /** Keep the top N by count. 1 to 500. Default: all. */
  limit?: number;
}

export interface SpeciesResponse {
  /** `custom` when the request gave dates. */
  period: SpeciesPeriod | "custom";
  /** `null` for the `all` period. */
  start_date: ISODate | null;
  end_date: ISODate | null;
  /** Most detections first. */
  species: SpeciesStats[];
  /** Species in the period, before `limit`. */
  species_count: number;
  /** Detections in the period, before `limit`. */
  detections: number;
}

// birdnet_go/detections ------------------------------------------------------

export interface DetectionsRequest extends EntryScoped {
  type: "birdnet_go/detections";
  /** 1 to 100. Default 20. */
  limit?: number;
  /** Default 0. */
  offset?: number;
  /** Scientific name. */
  species?: string;
  /** Not available in guest mode. */
  source?: SourceKey;
  /** Inclusive. Give both or neither. */
  start_date?: ISODate;
  end_date?: ISODate;
  /** 0 to 1. */
  min_confidence?: number;
}

export interface DetectionsResponse {
  /** Newest first. */
  detections: Detection[];
  /** Matches on the server, before paging. */
  total: number;
  limit: number;
  offset: number;
}

// birdnet_go/activity/day ----------------------------------------------------

export interface ActivityDayRequest extends EntryScoped {
  type: "birdnet_go/activity/day";
  /** Default: today. */
  date?: ISODate;
}

export interface ActivityDayResponse {
  date: ISODate;
  /** Detections on that date. */
  total: number;
  /** Detections per local hour, 24 numbers. */
  hourly_totals: number[];
  /** Most detections first. `hourly_counts` is set on every row. */
  species: SpeciesStats[];
  sun: SunTimes | null;
}

// birdnet_go/activity/range --------------------------------------------------

export interface ActivityRangeRequest extends EntryScoped {
  type: "birdnet_go/activity/range";
  /** Days ending today. 1 to 90. Default 7. Ignored when dates are given. */
  days?: number;
  /** Inclusive, at most 90 days apart. Give both or neither. */
  start_date?: ISODate;
  end_date?: ISODate;
  /** Scientific name: count only this species. */
  species?: string;
}

export interface ActivityRangeResponse {
  start_date: ISODate;
  end_date: ISODate;
  /** Oldest first, one row per day, zero-filled. */
  days: DailyCount[];
  total: number;
}

// birdnet_go/media/sign ------------------------------------------------------

export interface MediaSignRequest extends EntryScoped {
  type: "birdnet_go/media/sign";
  /** 1 to 100 paths taken from this contract's `MediaPath` fields. */
  paths: MediaPath[];
}

export interface MediaSignResponse {
  /**
   * Signed, same-origin URL for each requested path. A path that is not a
   * media path of a loaded entry is left out rather than failing the batch.
   */
  urls: Partial<Record<MediaPath, string>>;
  /** The earliest expiry among `urls`. Sign again before this time. */
  expires_at: ISODateTime;
}

// Command map ----------------------------------------------------------------

/** Request and response of each one-shot command, keyed by `type`. */
export interface WsCommandMap {
  "birdnet_go/entries": {
    request: EntriesRequest;
    response: EntriesResponse;
  };
  "birdnet_go/species": {
    request: SpeciesRequest;
    response: SpeciesResponse;
  };
  "birdnet_go/detections": {
    request: DetectionsRequest;
    response: DetectionsResponse;
  };
  "birdnet_go/activity/day": {
    request: ActivityDayRequest;
    response: ActivityDayResponse;
  };
  "birdnet_go/activity/range": {
    request: ActivityRangeRequest;
    response: ActivityRangeResponse;
  };
  "birdnet_go/media/sign": {
    request: MediaSignRequest;
    response: MediaSignResponse;
  };
}

export type WsCommandType = keyof WsCommandMap;
export type WsRequest<T extends WsCommandType> = WsCommandMap[T]["request"];
export type WsResponse<T extends WsCommandType> = WsCommandMap[T]["response"];

/** `code` of a failed command (`{ code, message }`, as Home Assistant sends). */
export type WsErrorCode =
  /** `entry_id` left out while several entries are loaded. */
  | "entry_required"
  /** No entry with that id, or no BirdNET-Go entry at all. */
  | "not_found"
  /** The entry exists but is not loaded. */
  | "not_loaded"
  /** BirdNET-Go could not be reached or answered with an error. */
  | "unavailable"
  /** BirdNET-Go rejected the stored credentials. */
  | "auth_failed"
  /** The request named a source this entry does not have. */
  | "unknown_source"
  /** The command needs source names, which guest mode does not have. */
  | "not_supported"
  /** The message failed validation (Home Assistant's own code). */
  | "invalid_format"
  | "unknown_error";

export interface WsError {
  code: WsErrorCode | (string & {});
  message: string;
}

// ---------------------------------------------------------------------------
// Card configuration
// ---------------------------------------------------------------------------

export type CardType =
  | "custom:birdnet-go-detection-card"
  | "custom:birdnet-go-species-card"
  | "custom:birdnet-go-sources-card"
  | "custom:birdnet-go-activity-card"
  | "custom:birdnet-go-stats-card"
  | "custom:birdnet-go-server-card";

/** Options every card accepts. */
export interface BaseCardConfig {
  type: CardType;
  /** Which server. May be left out when only one is configured. */
  entry_id?: EntryId;
  /** Card heading. Each card has a localised default; `""` hides it. */
  title?: string;
}

export interface DetectionCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-detection-card";
  /** Only show detections from this source. Default: all sources. */
  source?: SourceKey;
  /** Default true. */
  show_spectrogram?: boolean;
  /** Playback control. Default true. */
  show_audio?: boolean;
  /** Earlier detections listed under the hero, 0 to 12. Default 4. */
  recent_count?: number;
}

export type SpeciesSort = "count" | "recent" | "name" | "confidence";

export interface SpeciesCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-species-card";
  /** Period shown first. Default `today`. */
  period?: SpeciesPeriod;
  /** Let viewers switch period. Default true. */
  show_period_toggle?: boolean;
  /** Default `count`. */
  sort?: SpeciesSort;
  /** Rows before "Show all", 1 to 50. 0 shows every species. Default 8. */
  rows?: number;
  /** Hour-of-day strip on each row (day periods only). Default true. */
  show_heat_strip?: boolean;
  /** Species photos. Default true. */
  show_images?: boolean;
}

export interface SourcesCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-sources-card";
  /** Sources to show, in this order. Default: all, by name. */
  sources?: SourceKey[];
  /** One line per source. Default false. */
  compact?: boolean;
  /** Live level meters. Default true. */
  show_levels?: boolean;
  /** "Hearing now" line from in-progress detections. Default true. */
  show_pending?: boolean;
}

export type ActivityView = "day" | "week";

export interface ActivityCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-activity-card";
  /** View shown first. Default `day`. */
  view?: ActivityView;
  /** Let viewers switch view. Default true. */
  show_view_toggle?: boolean;
  /** Species rows in the day heatmap, 0 to 20. 0 shows totals only. Default 6. */
  rows?: number;
  /** Days in the week view. Default 7. */
  days?: 7 | 14 | 30;
  /** Sunrise and sunset markers in the day view. Default true. */
  show_sun?: boolean;
}

export type StatKey =
  | "detections_today"
  | "species_today"
  | "new_species_today"
  | "detections_week"
  | "species_week"
  | "species_total";

export interface StatsCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-stats-card";
  /**
   * Tiles, in order. Default: `detections_today`, `species_today`,
   * `new_species_today`, `species_total`.
   */
  stats?: StatKey[];
  /** 7-day sparkline on the `detections_today` tile. Default true. */
  show_trend?: boolean;
}

export interface ServerCardConfig extends BaseCardConfig {
  type: "custom:birdnet-go-server-card";
  /** CPU, memory and disk meters. Default true. */
  show_resources?: boolean;
  /** Version and database lines. Default true. */
  show_details?: boolean;
}

export type CardConfig =
  | DetectionCardConfig
  | SpeciesCardConfig
  | SourcesCardConfig
  | ActivityCardConfig
  | StatsCardConfig
  | ServerCardConfig;

/** Short card names used by the dashboard strategy. */
export type CardKey =
  | "detection"
  | "stats"
  | "species"
  | "activity"
  | "sources"
  | "server";

/**
 * `strategy:` block of a dashboard or of a single view.
 *
 * As a dashboard strategy it makes one view per configured server (or one
 * view for `entry_id`). As a view strategy it makes that server's view.
 */
export interface StrategyConfig {
  type: "custom:birdnet-go";
  /** Default: every configured server (dashboard) or the only one (view). */
  entry_id?: EntryId;
  /** View title. Default: the entry title. */
  title?: string;
  /** View icon. Default `mdi:bird`. */
  icon?: string;
  /** Cards to leave out. */
  hide?: CardKey[];
  /** Per-card option overrides, merged over each card's defaults. */
  cards?: {
    detection?: Partial<Omit<DetectionCardConfig, "type" | "entry_id">>;
    stats?: Partial<Omit<StatsCardConfig, "type" | "entry_id">>;
    species?: Partial<Omit<SpeciesCardConfig, "type" | "entry_id">>;
    activity?: Partial<Omit<ActivityCardConfig, "type" | "entry_id">>;
    sources?: Partial<Omit<SourcesCardConfig, "type" | "entry_id">>;
    server?: Partial<Omit<ServerCardConfig, "type" | "entry_id">>;
  };
}
