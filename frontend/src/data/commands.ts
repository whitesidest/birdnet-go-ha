/**
 * Typed wrappers for the integration's one-shot WebSocket commands
 * (architecture.md §10.3, §10.5 to §10.9) and a small request cache.
 */
import type {
  EntriesResponse,
  EntryId,
  WsCommandType,
  WsError,
  WsRequest,
  WsResponse,
} from "../types/contract";
import type { HassConnection, HassMessage, HomeAssistant } from "../types/ha";

/** Home Assistant's own code for a command it does not know. */
export const UNKNOWN_COMMAND = "unknown_command";
/** Our code for a command that failed because the WebSocket dropped. */
export const CONNECTION_LOST = "connection_lost";

/**
 * Normalise anything a failed `callWS` / `subscribeMessage` can reject with
 * into `{ code, message }`.
 */
export function toWsError(err: unknown): WsError {
  if (err && typeof err === "object" && "code" in err) {
    const { code, message } = err as { code: unknown; message?: unknown };
    return {
      code: String(code),
      message: typeof message === "string" ? message : String(code),
    };
  }
  // home-assistant-js-websocket rejects with a bare number when the socket
  // drops (ERR_CONNECTION_LOST and friends).
  if (typeof err === "number") return { code: CONNECTION_LOST, message: `connection error ${err}` };
  if (err instanceof Error) return { code: "unknown_error", message: err.message };
  return { code: "unknown_error", message: String(err) };
}

/** Send one command and return its typed result. Rejects with a `WsError`. */
export async function callCommand<T extends WsCommandType>(
  hass: HomeAssistant,
  request: WsRequest<T> & { type: T },
): Promise<WsResponse<T>> {
  try {
    return await hass.callWS<WsResponse<T>>(request as unknown as HassMessage);
  } catch (err) {
    throw toWsError(err);
  }
}

interface CacheEntry {
  expires: number;
  promise: Promise<unknown>;
}

const caches = new WeakMap<HassConnection, Map<string, CacheEntry>>();

/** Default lifetime of a cached answer: matches the backend's own 60 s cache. */
export const DEFAULT_CACHE_MS = 60_000;

/**
 * Like `callCommand`, but answers repeated identical requests on the same
 * connection from memory for `ttlMs`. Concurrent identical requests share one
 * round trip. Failures are not cached.
 */
export function cachedCommand<T extends WsCommandType>(
  hass: HomeAssistant,
  request: WsRequest<T> & { type: T },
  ttlMs = DEFAULT_CACHE_MS,
): Promise<WsResponse<T>> {
  let cache = caches.get(hass.connection);
  if (!cache) {
    cache = new Map();
    caches.set(hass.connection, cache);
  }
  const key = stableKey(request);
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.promise as Promise<WsResponse<T>>;

  const promise = callCommand<T>(hass, request);
  const entry: CacheEntry = { expires: now + ttlMs, promise };
  cache.set(key, entry);
  promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return promise;
}

/** Forget cached answers for a connection (all of them, or one command type). */
export function clearCommandCache(hass: HomeAssistant, type?: WsCommandType): void {
  const cache = caches.get(hass.connection);
  if (!cache) return;
  if (!type) {
    cache.clear();
    return;
  }
  for (const key of [...cache.keys()]) {
    if (key.startsWith(`${JSON.stringify(type)}|`)) cache.delete(key);
  }
}

function stableKey(request: object): string {
  const { type, ...rest } = request as { type: string } & Record<string, unknown>;
  const sorted = Object.keys(rest)
    .sort()
    .map((k) => [k, rest[k]]);
  return `${JSON.stringify(type)}|${JSON.stringify(sorted)}`;
}

/** `birdnet_go/entries`, cached briefly. Used by editors and the strategy. */
export function fetchEntries(hass: HomeAssistant, ttlMs = 10_000): Promise<EntriesResponse> {
  return cachedCommand(hass, { type: "birdnet_go/entries" }, ttlMs);
}

/** Pull the entry id out of a media path `/api/birdnet_go/<entry_id>/media/...`. */
export function entryIdOfPath(path: string): EntryId | null {
  const match = /^\/api\/birdnet_go\/([^/]+)\/media\//.exec(path);
  return match?.[1] ?? null;
}
