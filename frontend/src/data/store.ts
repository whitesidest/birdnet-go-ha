/**
 * Subscription store (architecture.md §15.2).
 *
 * Every card on a page that shows the same server shares one
 * `birdnet_go/subscribe` subscription through one `EntryStore`. The store
 * keeps the last snapshot, applies `update` events by replacing whole
 * sections, and retries with backoff when the entry is reloading.
 *
 * When the integration is missing or older than the cards (the command is
 * unknown), the store settles in the `error` state with code
 * `unknown_command`; cards then show "not installed or needs an update".
 */
import type {
  AudioLevel,
  EntryId,
  PendingDetection,
  Snapshot,
  SourceKey,
  SubscribeRequest,
  SubscriptionEvent,
  WsError,
} from "../types/contract";
import type { HassConnection, HassMessage, HomeAssistant } from "../types/ha";
import { CONNECTION_LOST, toWsError } from "./commands";

export type StoreStatus = "connecting" | "ready" | "reconnecting" | "error";

export interface StoreState {
  status: StoreStatus;
  /** Last known snapshot, kept while reconnecting. */
  snapshot: Snapshot | null;
  /** Set when `status` is `error`. */
  error: WsError | null;
  levels: Record<SourceKey, AudioLevel>;
  pending: PendingDetection[];
  /** When the current `reconnecting` stretch began (ms since epoch). */
  reconnectingSince: number | null;
}

export interface StoreOptions {
  levels?: boolean;
  pending?: boolean;
}

export type StoreListener = (state: StoreState) => void;

export interface EntryStore {
  readonly state: StoreState;
  /**
   * Listen to state changes. The listener is called once right away with the
   * current state. Returns the function that stops listening.
   */
  subscribe(listener: StoreListener, options?: StoreOptions): () => void;
  /** Drop an `error` state and subscribe again now. */
  retry(): void;
}

/** Retry delays after `closed: unloaded` or `not_loaded`, in ms (§15.2). */
export const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** How long `not_loaded` retries run before the card shows an error (§17.6). */
export const NOT_LOADED_GRACE_MS = 60_000;
/** How long a store stays subscribed after its last listener left. */
export const CLOSE_DELAY_MS = 5_000;

const INITIAL_STATE: StoreState = Object.freeze({
  status: "connecting",
  snapshot: null,
  error: null,
  levels: {},
  pending: [],
  reconnectingSince: null,
}) as StoreState;

class EntryStoreImpl implements EntryStore {
  state: StoreState = INITIAL_STATE;

  private readonly listeners = new Map<StoreListener, StoreOptions>();
  private unsubscribe: (() => Promise<void>) | null = null;
  /** Bumped on every (re)subscribe; events from older generations are dropped. */
  private generation = 0;
  private open = false;
  private flags = { levels: false, pending: false };
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryIndex = 0;

  constructor(
    private readonly connection: HassConnection,
    private readonly entryId: EntryId | undefined,
  ) {}

  subscribe(listener: StoreListener, options: StoreOptions = {}): () => void {
    this.listeners.set(listener, options);
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    if (!this.open) {
      this.openSubscription();
    } else if (this.flagsChanged()) {
      this.openSubscription();
    }
    listener(this.state);
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) {
        clearTimeout(this.closeTimer);
        this.closeTimer = setTimeout(() => this.close(), CLOSE_DELAY_MS);
      } else if (this.flagsChanged()) {
        this.openSubscription();
      }
    };
  }

  retry(): void {
    this.retryIndex = 0;
    this.setState({ status: "connecting", error: null, reconnectingSince: null });
    this.openSubscription();
  }

  private unionFlags(): { levels: boolean; pending: boolean } {
    let levels = false;
    let pending = false;
    for (const options of this.listeners.values()) {
      levels ||= Boolean(options.levels);
      pending ||= Boolean(options.pending);
    }
    return { levels, pending };
  }

  private flagsChanged(): boolean {
    const next = this.unionFlags();
    return next.levels !== this.flags.levels || next.pending !== this.flags.pending;
  }

  private openSubscription(): void {
    this.dropSubscription();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.open = true;
    this.flags = this.unionFlags();
    const generation = ++this.generation;

    const message: SubscribeRequest = {
      type: "birdnet_go/subscribe",
      levels: this.flags.levels,
      pending: this.flags.pending,
    };
    if (this.entryId) message.entry_id = this.entryId;

    let subscription: Promise<() => Promise<void>>;
    try {
      subscription = this.connection.subscribeMessage<SubscriptionEvent>(
        (event) => {
          if (generation === this.generation) this.handleEvent(event);
        },
        message as unknown as HassMessage,
        { resubscribe: true },
      );
    } catch (err) {
      this.handleError(toWsError(err));
      return;
    }
    subscription.then(
      (unsubscribe) => {
        if (generation === this.generation) {
          this.unsubscribe = unsubscribe;
        } else {
          void unsubscribe().catch(() => undefined);
        }
      },
      (err: unknown) => {
        if (generation !== this.generation) return;
        // Cards log the error when they show it.
        this.handleError(toWsError(err));
      },
    );
  }

  private dropSubscription(): void {
    this.generation++;
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    if (unsubscribe) void unsubscribe().catch(() => undefined);
  }

  private close(): void {
    this.closeTimer = undefined;
    this.dropSubscription();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.open = false;
    this.retryIndex = 0;
    // Keep the snapshot: a card that comes back shows it while reconnecting.
    this.state = { ...this.state, status: "connecting", error: null, reconnectingSince: null };
  }

  private handleEvent(event: SubscriptionEvent): void {
    switch (event.type) {
      case "snapshot":
        this.retryIndex = 0;
        this.setState({
          status: "ready",
          snapshot: event.snapshot,
          error: null,
          reconnectingSince: null,
        });
        break;
      case "update":
        if (this.state.snapshot) {
          this.setState({ snapshot: { ...this.state.snapshot, ...event.changes } });
        }
        break;
      case "levels":
        this.setState({ levels: event.levels });
        break;
      case "pending":
        this.setState({ pending: event.pending });
        break;
      case "closed":
        // The server already dropped the subscription.
        this.unsubscribe = null;
        this.generation++;
        if (event.reason === "removed") {
          this.setState({
            status: "error",
            error: { code: "not_found", message: "The BirdNET-Go entry was removed." },
          });
        } else {
          this.scheduleRetry(false);
        }
        break;
      default:
        break;
    }
  }

  private handleError(error: WsError): void {
    this.unsubscribe = null;
    if (error.code === "not_loaded") {
      this.scheduleRetry(true, error);
    } else if (error.code === CONNECTION_LOST) {
      this.scheduleRetry(false);
    } else {
      this.setState({ status: "error", error, reconnectingSince: null });
    }
  }

  /**
   * Retry with backoff. With `escalate`, after NOT_LOADED_GRACE_MS of
   * retrying the state turns into an error, while the retries go on.
   */
  private scheduleRetry(escalate: boolean, error?: WsError): void {
    const now = Date.now();
    const since = this.state.reconnectingSince ?? now;
    if (escalate && error && now - since >= NOT_LOADED_GRACE_MS) {
      this.setState({ status: "error", error, reconnectingSince: since });
    } else {
      this.setState({ status: "reconnecting", error: null, reconnectingSince: since });
    }
    const delay = RETRY_DELAYS_MS[Math.min(this.retryIndex, RETRY_DELAYS_MS.length - 1)];
    this.retryIndex++;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.open) this.openSubscription();
    }, delay);
  }

  private setState(patch: Partial<StoreState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners.keys()]) {
      try {
        listener(this.state);
      } catch (err) {
        console.error("BirdNET-Go: store listener failed", err);
      }
    }
  }
}

const stores = new WeakMap<HassConnection, Map<string, EntryStoreImpl>>();

/** The shared store for one server: one per `(hass.connection, entry_id)`. */
export function getStore(hass: HomeAssistant, entryId?: EntryId): EntryStore {
  let byEntry = stores.get(hass.connection);
  if (!byEntry) {
    byEntry = new Map();
    stores.set(hass.connection, byEntry);
  }
  const key = entryId ?? "";
  let store = byEntry.get(key);
  if (!store) {
    store = new EntryStoreImpl(hass.connection, entryId || undefined);
    byEntry.set(key, store);
  }
  return store;
}
