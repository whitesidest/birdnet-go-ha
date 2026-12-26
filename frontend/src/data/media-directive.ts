/**
 * `signedSrc(path)`: a Lit directive for the `src` of `<img>`, `<audio>`,
 * `<video>` or `<source>` that signs the path first (§15.3).
 *
 *   html`<img src=${signedSrc(species.image)} @bn-media-state=${onState}>`
 *
 * The element receives `bn-media-state` events (not bubbling) whose
 * `detail.state` is `loading`, `pending` (BirdNET-Go is still saving the
 * clip), `loaded`, `missing` or `error`, so a component can show its own
 * placeholder. A `null` path removes the attribute.
 */
import { noChange, nothing, type AttributePart } from "lit";
import { AsyncDirective, PartType, directive, type PartInfo } from "lit/async-directive.js";
import type { MediaPath } from "../types/contract";
import type { HomeAssistant } from "../types/ha";
import {
  getMediaHass,
  isNotSigned,
  newAttempts,
  recoverMedia,
  signedUrl,
  type MediaAttempts,
} from "./media";

export type MediaState = "loading" | "pending" | "loaded" | "missing" | "error";

export interface MediaStateDetail {
  state: MediaState;
  path: MediaPath | null;
}

declare global {
  interface HTMLElementEventMap {
    "bn-media-state": CustomEvent<MediaStateDetail>;
  }
}

class SignedSrcDirective extends AsyncDirective {
  private element: HTMLElement | undefined;
  private path: MediaPath | null = null;
  private hass: HomeAssistant | undefined;
  private currentUrl: string | null = null;
  private attempts: MediaAttempts = newAttempts();
  private token = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(partInfo: PartInfo) {
    super(partInfo);
    if (partInfo.type !== PartType.ATTRIBUTE) {
      throw new Error("signedSrc() can only be used in an attribute binding");
    }
  }

  render(_path: MediaPath | null | undefined, _hass?: HomeAssistant): unknown {
    return nothing;
  }

  override update(
    part: AttributePart,
    [path, hass]: [MediaPath | null | undefined, HomeAssistant?],
  ): unknown {
    if (!this.element) {
      this.element = part.element as HTMLElement;
      this.element.addEventListener("error", this.onError);
      this.element.addEventListener("load", this.onLoad);
      this.element.addEventListener("loadeddata", this.onLoad);
    }
    this.hass = hass ?? getMediaHass();
    const next = path ?? null;
    if (next === this.path) return this.currentUrl ?? noChange;
    this.path = next;
    this.attempts = newAttempts();
    this.currentUrl = null;
    clearTimeout(this.retryTimer);
    const token = ++this.token;
    if (!next) {
      return nothing;
    }
    if (!this.hass) {
      this.emit("error");
      return nothing;
    }
    this.emit("loading");
    signedUrl(this.hass, next).then(
      (url) => {
        if (token !== this.token) return;
        this.currentUrl = url;
        this.setValue(url);
      },
      (err: unknown) => {
        if (token !== this.token) return;
        if (isNotSigned(err)) {
          // Nothing the server will serve: a placeholder, not an error.
          this.emit("missing");
          return;
        }
        console.warn("BirdNET-Go: could not sign media path", next, err);
        this.emit("error");
      },
    );
    return nothing;
  }

  private emit(state: MediaState): void {
    this.element?.dispatchEvent(
      new CustomEvent<MediaStateDetail>("bn-media-state", {
        detail: { state, path: this.path },
      }),
    );
  }

  private readonly onLoad = (): void => {
    if (this.currentUrl) this.emit("loaded");
  };

  private readonly onError = (): void => {
    const path = this.path;
    const failed = this.currentUrl;
    const hass = this.hass;
    if (!path || !failed || !hass) return;
    const token = this.token;
    void recoverMedia(hass, path, failed, this.attempts).then((recovery) => {
      if (token !== this.token) return;
      if (recovery.action !== "retry") {
        this.emit(recovery.action);
        return;
      }
      this.emit(recovery.state);
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        if (token !== this.token) return;
        // Re-setting the same URL does not reload; clear it first.
        this.setValue(nothing);
        this.currentUrl = recovery.url;
        queueMicrotask(() => {
          if (token === this.token) this.setValue(recovery.url);
        });
      }, recovery.delayMs);
    });
  };

  override disconnected(): void {
    clearTimeout(this.retryTimer);
  }

  override reconnected(): void {
    if (this.currentUrl) this.setValue(this.currentUrl);
  }
}

/** Sign `path` and bind the result to the attribute. See the module comment. */
export const signedSrc = directive(SignedSrcDirective);
