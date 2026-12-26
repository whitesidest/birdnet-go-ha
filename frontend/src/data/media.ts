/**
 * Signed media helper (architecture.md §15.3).
 *
 * `MediaPath`s from the contract cannot be loaded by `<img>` or `<audio>` as
 * they are; they are exchanged for signed URLs with `birdnet_go/media/sign`.
 * Paths requested in the same animation frame go out in one command, and
 * signed URLs are cached until five minutes before they expire.
 *
 * Templates use the `signedSrc(path)` directive so they never see an
 * unsigned path; see `media-directive.ts`.
 */
import type { EntryId, MediaPath } from "../types/contract";
import type { HassConnection, HomeAssistant } from "../types/ha";
import { callCommand, entryIdOfPath } from "./commands";

/** Re-sign this long before `expires_at`. */
export const RESIGN_MARGIN_MS = 5 * 60_000;
/** The command accepts at most this many paths. */
export const MAX_PATHS_PER_SIGN = 100;
/** Error code a path is rejected with when the server would not sign it. */
export const NOT_SIGNED = "not_signed";

/** Whether `err` says the server left the path out of a sign response. */
export function isNotSigned(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === NOT_SIGNED;
}

interface CachedUrl {
  url: string;
  /** Use the URL until this time (ms since epoch). */
  validUntil: number;
}

interface Waiter {
  resolve: (url: string) => void;
  reject: (err: unknown) => void;
}

interface ConnectionMedia {
  cache: Map<MediaPath, CachedUrl>;
  queue: Map<MediaPath, Waiter[]>;
  scheduled: boolean;
}

const perConnection = new WeakMap<HassConnection, ConnectionMedia>();

function mediaFor(hass: HomeAssistant): ConnectionMedia {
  let media = perConnection.get(hass.connection);
  if (!media) {
    media = { cache: new Map(), queue: new Map(), scheduled: false };
    perConnection.set(hass.connection, media);
  }
  return media;
}

/** Run `fn` at the next animation frame, or after 50 ms in a hidden tab. */
function nextFrame(fn: () => void): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    fn();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(once);
  setTimeout(once, 50);
}

/** A loadable URL for `path`, signed in a batch with its neighbours. */
export function signedUrl(hass: HomeAssistant, path: MediaPath): Promise<string> {
  const media = mediaFor(hass);
  const hit = media.cache.get(path);
  if (hit && hit.validUntil > Date.now()) return Promise.resolve(hit.url);

  return new Promise<string>((resolve, reject) => {
    const waiters = media.queue.get(path);
    if (waiters) {
      waiters.push({ resolve, reject });
    } else {
      media.queue.set(path, [{ resolve, reject }]);
    }
    if (!media.scheduled) {
      media.scheduled = true;
      nextFrame(() => void flush(hass, media));
    }
  });
}

/** Forget the signed URL for `path`, e.g. after it was rejected with 401. */
export function invalidateSignedUrl(hass: HomeAssistant, path: MediaPath): void {
  mediaFor(hass).cache.delete(path);
}

async function flush(hass: HomeAssistant, media: ConnectionMedia): Promise<void> {
  media.scheduled = false;
  const batch = new Map(media.queue);
  media.queue.clear();

  // Group by entry so each command is unambiguous when several servers exist.
  const groups = new Map<EntryId | null, MediaPath[]>();
  for (const path of batch.keys()) {
    const entryId = entryIdOfPath(path);
    const group = groups.get(entryId);
    if (group) group.push(path);
    else groups.set(entryId, [path]);
  }

  const requests: Promise<void>[] = [];
  for (const [entryId, paths] of groups) {
    for (let i = 0; i < paths.length; i += MAX_PATHS_PER_SIGN) {
      const chunk = paths.slice(i, i + MAX_PATHS_PER_SIGN);
      requests.push(signChunk(hass, media, entryId, chunk, batch));
    }
  }
  await Promise.all(requests);
}

async function signChunk(
  hass: HomeAssistant,
  media: ConnectionMedia,
  entryId: EntryId | null,
  paths: MediaPath[],
  batch: Map<MediaPath, Waiter[]>,
): Promise<void> {
  try {
    const response = await callCommand(hass, {
      type: "birdnet_go/media/sign",
      paths,
      ...(entryId ? { entry_id: entryId } : {}),
    });
    const expires = Date.parse(response.expires_at);
    const validUntil = Number.isFinite(expires)
      ? expires - RESIGN_MARGIN_MS
      : Date.now() + RESIGN_MARGIN_MS;
    for (const path of paths) {
      const url = response.urls[path];
      const waiters = batch.get(path) ?? [];
      if (url) {
        media.cache.set(path, { url, validUntil });
        for (const w of waiters) w.resolve(url);
      } else {
        // Left out by the server: not a path it will ever serve (§10.9).
        const err = { code: NOT_SIGNED, message: `No signed URL for ${path}` };
        for (const w of waiters) w.reject(err);
      }
    }
  } catch (err) {
    for (const path of paths) for (const w of batch.get(path) ?? []) w.reject(err);
  }
}

/** What a component should do after an element failed to load a signed URL. */
export type MediaRecovery =
  | { action: "retry"; url: string; delayMs: number; state: "loading" | "pending" }
  | { action: "missing" }
  | { action: "error" };

/** Retries already spent on one element for one path. */
export interface MediaAttempts {
  auth: number;
  pending: number;
  other: number;
}

export const newAttempts = (): MediaAttempts => ({ auth: 0, pending: 0, other: 0 });

/** How many 503 retries before giving up. */
export const MAX_PENDING_RETRIES = 5;
/** Lower bound for the delay before retrying a 503. */
export const MIN_PENDING_DELAY_MS = 2_000;
/** Delay before the single retry of any other failure. */
export const OTHER_RETRY_DELAY_MS = 5_000;

/**
 * Element error events carry no status code, so request the failed URL once
 * with `Range: bytes=0-0` and decide from its status (§15.3). Mutates
 * `attempts`.
 */
export async function recoverMedia(
  hass: HomeAssistant,
  path: MediaPath,
  failedUrl: string,
  attempts: MediaAttempts,
): Promise<MediaRecovery> {
  let status = 0;
  let retryAfter: string | null = null;
  try {
    const response = await fetch(failedUrl, {
      headers: { Range: "bytes=0-0" },
      credentials: "same-origin",
      cache: "no-store",
    });
    status = response.status;
    retryAfter = response.headers.get("Retry-After");
  } catch {
    status = 0;
  }

  if (status === 401 || status === 403) {
    if (attempts.auth >= 1) return { action: "error" };
    attempts.auth++;
    invalidateSignedUrl(hass, path);
    try {
      const url = await signedUrl(hass, path);
      return { action: "retry", url, delayMs: 0, state: "loading" };
    } catch {
      return { action: "error" };
    }
  }
  if (status === 503) {
    if (attempts.pending >= MAX_PENDING_RETRIES) return { action: "error" };
    attempts.pending++;
    const seconds = Number(retryAfter);
    const delayMs = Math.max(
      MIN_PENDING_DELAY_MS,
      Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0,
    );
    return { action: "retry", url: failedUrl, delayMs, state: "pending" };
  }
  if (status === 404) return { action: "missing" };
  if (attempts.other >= 1) return { action: "error" };
  attempts.other++;
  return { action: "retry", url: failedUrl, delayMs: OTHER_RETRY_DELAY_MS, state: "loading" };
}

let defaultHass: HomeAssistant | undefined;

/**
 * Remember the page's `hass` for `signedSrc(path)` calls that do not pass
 * one. The base card calls this whenever it receives `hass`.
 */
export function setMediaHass(hass: HomeAssistant | undefined): void {
  if (hass) defaultHass = hass;
}

export function getMediaHass(): HomeAssistant | undefined {
  return defaultHass;
}
