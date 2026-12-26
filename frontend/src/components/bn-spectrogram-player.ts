/**
 * `<bn-spectrogram-player>`: the spectrogram is the player (architecture.md
 * §17.1, §18.1). A full-width sonogram that plays when pressed, with a
 * playhead crossing it.
 *
 * - `spectrogram` and `audio`: the band is one tab stop (`role="slider"`).
 *   Press, Space or Enter plays and pauses; pressing the band while it plays
 *   seeks there; Left and Right seek one second.
 * - `spectrogram` only: a plain image.
 * - `audio` only: a slim play bar with a progress rail.
 * - neither loads (404, no clip): the element hides itself, `state="missing"`.
 * - BirdNET-Go is still writing the clip (503): a neutral track saying so,
 *   which loads by itself when the recording is ready.
 *
 * Both paths go through the signed media proxy. Only one player plays at a
 * time on the page. Events: `bn-playback` (`playing`, `paused`, `ended`) and
 * `bn-player-state` (`loading`, `ready`, `pending`, `missing`, `error`).
 */
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, query, state } from "lit/decorators.js";
import { signedSrc, type MediaState, type MediaStateDetail } from "../data/media-directive";
import type { MediaPath } from "../types/contract";
import { defineElement, fireEvent } from "../util/dom";
import { BnElement, componentStyles, prefersReducedMotion } from "./base";
import { icon, mdiPause, mdiPlay, mdiTimerSand } from "./icons";
import { claimPlayback, releasePlayback } from "./playback";
import { formatClock } from "./text";

export type PlayerState = "loading" | "ready" | "pending" | "missing" | "error";
export type PlaybackState = "playing" | "paused" | "ended";

/** Left and Right seek by this many seconds. */
export const SEEK_STEP_S = 1;

declare global {
  interface HTMLElementEventMap {
    "bn-playback": CustomEvent<{ state: PlaybackState }>;
    "bn-player-state": CustomEvent<{ state: PlayerState }>;
  }
  interface HTMLElementTagNameMap {
    "bn-spectrogram-player": BnSpectrogramPlayer;
  }
}

const failed = (s: MediaState) => s === "missing" || s === "error";

export class BnSpectrogramPlayer extends BnElement {
  static override styles = [
    ...componentStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
        --_inset: var(--bn-player-inset, 16px);
      }
      :host([state="missing"]),
      :host([state="error"]) {
        display: none;
      }
      .surface {
        position: relative;
        display: block;
        user-select: none;
        -webkit-user-select: none;
        -webkit-tap-highlight-color: transparent;
        touch-action: manipulation;
        --bn-progress: 0;
      }
      .surface[role="slider"] {
        cursor: pointer;
      }

      /* ---- The band ---------------------------------------------------- */
      .band {
        height: var(--bn-player-height, clamp(72px, 22cqw, 140px));
        overflow: hidden;
        background: var(--bn-track);
      }
      /*
       * The band runs edge to edge inside a card that clips, so its focus
       * ring is drawn inside it, above the image: light with a dark edge, to
       * show on any spectrogram.
       */
      .band:focus-visible {
        outline: none;
      }
      .band:focus-visible::after {
        content: "";
        position: absolute;
        inset: 4px;
        border: 2px solid var(--bn-on-media);
        border-radius: 3px;
        outline: 1px solid var(--bn-media-scrim);
        pointer-events: none;
      }
      .spectrogram {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: fill;
        opacity: 0;
        transition: opacity var(--bn-duration) ease-out;
        pointer-events: none;
      }
      .band[data-image="loaded"] .spectrogram {
        opacity: 1;
      }
      .playhead {
        position: absolute;
        top: 0;
        bottom: 0;
        left: calc(var(--bn-progress) * 100%);
        width: 2px;
        margin-left: -1px;
        background: var(--bn-on-media);
        outline: 1px solid var(--bn-media-scrim);
        pointer-events: none;
      }
      .button {
        position: absolute;
        top: 50%;
        left: var(--_inset);
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin-top: -22px;
        border-radius: 50%;
        background: var(--bn-on-media);
        color: var(--bn-media-ink);
        outline: 1px solid var(--bn-media-scrim);
        --mdc-icon-size: 26px;
        transition: box-shadow var(--bn-duration) ease-out;
      }
      /* A ring, not a shadow: the answer to hover and focus. */
      .band:hover .button,
      .band:focus-visible .button {
        box-shadow: 0 0 0 5px color-mix(in srgb, var(--bn-on-media) 32%, transparent);
      }
      .time {
        position: absolute;
        right: var(--_inset);
        bottom: 8px;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--bn-media-scrim);
        color: var(--bn-on-media);
        font-size: 12px;
        line-height: 16px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        pointer-events: none;
      }
      .pending {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px var(--_inset);
        color: var(--bn-text-2);
        font-size: 14px;
        line-height: 20px;
        --mdc-icon-size: 20px;
      }

      /* ---- Audio only: the bar ------------------------------------------ */
      .bar {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 44px;
        padding-inline: var(--_inset);
        border-radius: var(--bn-radius-image);
      }
      .bar .button {
        position: static;
        flex: none;
        margin: 0;
        background: var(--bn-accent-wash);
        color: var(--bn-text);
        outline: none;
      }
      .bar:hover .button,
      .bar:focus-visible .button {
        box-shadow: 0 0 0 4px var(--bn-accent-wash);
      }
      .rail {
        flex: 1 1 auto;
        min-width: 24px;
        height: 4px;
        border-radius: 2px;
        background: var(--bn-track);
        overflow: hidden;
      }
      .rail-fill {
        width: calc(var(--bn-progress) * 100%);
        height: 100%;
        border-radius: 0 2px 2px 0;
        background: var(--bn-accent);
      }
      .bar .time {
        position: static;
        padding: 0;
        background: none;
        color: var(--bn-text-2);
      }
      .bar .pending {
        position: static;
        padding: 0;
      }
      audio {
        display: none;
      }
    `,
  ];

  /** `Detection.media.spectrogram`. */
  @property({ attribute: false }) spectrogram: MediaPath | null = null;

  /** `Detection.media.audio`. `null` makes the band a plain image. */
  @property({ attribute: false }) audio: MediaPath | null = null;

  /** Accessible name, e.g. "Recording of American Crow". */
  @property() label = "";

  /** No playback (the server is offline). The image still shows. */
  @property({ type: Boolean, reflect: true }) disabled = false;

  /** `none` defers every audio request until play is pressed (long lists). */
  @property() preload: "metadata" | "none" = "metadata";

  @state() private imageState: MediaState = "loading";
  @state() private audioState: MediaState = "loading";
  @state() private playing = false;
  @state() private current = 0;
  @state() private duration = 0;

  @query("audio") private audioEl?: HTMLAudioElement;
  @query(".surface") private surface?: HTMLElement;

  private frame = 0;
  private lastState?: PlayerState;

  // ---- Public API ---------------------------------------------------------

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Playback began and has not reached the end. */
  get hasStarted(): boolean {
    return this.playing || this.current > 0;
  }

  get playerState(): PlayerState {
    const image = this.imageUsable;
    const audio = this.audioUsable;
    if (!image && !audio) {
      return this.imageState === "error" || this.audioState === "error" ? "error" : "missing";
    }
    if (image ? this.imageState === "pending" : this.audioState === "pending") return "pending";
    if (image && this.imageState === "loading") return "loading";
    return "ready";
  }

  play(): void {
    const audio = this.audioEl;
    if (!audio || !this.canPlay) return;
    claimPlayback(this);
    try {
      const result = audio.play() as Promise<void> | undefined;
      result?.catch?.(() => {
        this.playing = false;
      });
    } catch {
      this.playing = false;
    }
  }

  pause(): void {
    this.audioEl?.pause();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  /** Jump to `seconds`. */
  seek(seconds: number): void {
    const audio = this.audioEl;
    if (!audio || !this.canPlay) return;
    const limit = this.duration > 0 ? this.duration : seconds;
    const next = Math.min(Math.max(0, seconds), limit);
    try {
      audio.currentTime = next;
    } catch {
      // Not seekable yet.
    }
    this.current = next;
    this.syncProgress(next);
  }

  // ---- State --------------------------------------------------------------

  private get imageUsable(): boolean {
    return Boolean(this.spectrogram) && !failed(this.imageState);
  }

  private get audioUsable(): boolean {
    return Boolean(this.audio) && !failed(this.audioState);
  }

  private get canPlay(): boolean {
    return this.audioUsable && !this.disabled && this.playerState !== "pending";
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("spectrogram")) this.imageState = this.spectrogram ? "loading" : "missing";
    if (changed.has("audio")) {
      this.audioEl?.pause();
      this.stopFrames();
      releasePlayback(this);
      this.audioState = this.audio ? "loading" : "missing";
      this.playing = false;
      this.current = 0;
      this.duration = 0;
    }
    if (changed.has("disabled") && this.disabled) this.audioEl?.pause();
  }

  protected override updated(): void {
    const next = this.playerState;
    if (next !== this.lastState) {
      this.lastState = next;
      this.setAttribute("state", next);
      this.dispatchEvent(new CustomEvent("bn-player-state", { detail: { state: next } }));
    }
    if (!this.playing) this.syncProgress(this.current);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.audioEl?.pause();
    this.stopFrames();
    releasePlayback(this);
  }

  private syncProgress(seconds: number): void {
    const ratio = this.duration > 0 ? Math.min(1, Math.max(0, seconds / this.duration)) : 0;
    this.surface?.style.setProperty("--bn-progress", ratio.toFixed(4));
  }

  /** Between `timeupdate` events (about 4 a second) the playhead glides. */
  private startFrames(): void {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") return;
    const step = () => {
      const audio = this.audioEl;
      if (!this.playing || !audio) return;
      this.syncProgress(audio.currentTime);
      this.frame = requestAnimationFrame(step);
    };
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(step);
  }

  private stopFrames(): void {
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private emitPlayback(playback: PlaybackState): void {
    fireEvent(this, "bn-playback", { state: playback });
  }

  // ---- Media events -------------------------------------------------------

  private readonly onImageState = (ev: CustomEvent<MediaStateDetail>): void => {
    this.imageState = ev.detail.state;
  };

  private readonly onAudioState = (ev: CustomEvent<MediaStateDetail>): void => {
    this.audioState = ev.detail.state;
  };

  private readonly onPlay = (): void => {
    this.playing = true;
    claimPlayback(this);
    this.startFrames();
    this.emitPlayback("playing");
  };

  private readonly onPause = (): void => {
    const ended = Boolean(this.audioEl?.ended);
    this.playing = false;
    this.stopFrames();
    if (!ended) this.emitPlayback("paused");
  };

  private readonly onEnded = (): void => {
    this.playing = false;
    this.current = 0;
    this.stopFrames();
    releasePlayback(this);
    this.emitPlayback("ended");
  };

  private readonly onTime = (): void => {
    const audio = this.audioEl;
    if (!audio || audio.ended) return;
    this.current = audio.currentTime;
    this.syncProgress(this.current);
  };

  private readonly onDuration = (): void => {
    const d = this.audioEl?.duration ?? 0;
    this.duration = Number.isFinite(d) && d > 0 ? d : 0;
  };

  // ---- Interaction --------------------------------------------------------

  private readonly onClick = (ev: MouseEvent): void => {
    if (!this.canPlay) return;
    const onButton = ev
      .composedPath()
      .some((node) => node instanceof Element && node.classList.contains("button"));
    if (this.playing && !onButton && this.duration > 0) {
      const target = this.renderRoot.querySelector<HTMLElement>(".band, .rail") ?? this.surface;
      const rect = target?.getBoundingClientRect();
      if (rect && rect.width > 0) {
        this.seek(((ev.clientX - rect.left) / rect.width) * this.duration);
        return;
      }
    }
    this.toggle();
  };

  private readonly onKeydown = (ev: KeyboardEvent): void => {
    if (!this.canPlay) return;
    switch (ev.key) {
      case " ":
      case "Enter":
        this.toggle();
        break;
      case "ArrowRight":
      case "ArrowUp":
        this.seek(this.current + SEEK_STEP_S);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        this.seek(this.current - SEEK_STEP_S);
        break;
      case "Home":
        this.seek(0);
        break;
      case "End":
        if (this.duration > 0) this.seek(this.duration);
        break;
      default:
        return;
    }
    ev.preventDefault();
  };

  // ---- Rendering ----------------------------------------------------------

  private timeText(): string {
    if (this.hasStarted && this.duration > 0) {
      return `${formatClock(this.current)} / ${formatClock(this.duration)}`;
    }
    return this.duration > 0 ? formatClock(this.duration) : "";
  }

  protected override render(): TemplateResult | typeof nothing {
    const playerState = this.playerState;
    const image = this.imageUsable;
    const canPlay = this.canPlay;
    const pending = playerState === "pending";
    const label = this.label || this.t("component.player.label");
    const time = this.timeText();

    const audio = this.audio
      ? html`<audio
          preload=${this.preload}
          src=${signedSrc(this.audio, this.hass)}
          @bn-media-state=${this.onAudioState}
          @play=${this.onPlay}
          @pause=${this.onPause}
          @ended=${this.onEnded}
          @timeupdate=${this.onTime}
          @loadedmetadata=${this.onDuration}
          @durationchange=${this.onDuration}
        ></audio>`
      : nothing;

    if (playerState === "missing" || playerState === "error") return html`${audio}`;

    const slider = canPlay
      ? {
          role: "slider",
          tabindex: "0",
          min: "0",
          max: String(Math.max(1, Math.round(this.duration))),
          now: String(Math.round(this.current)),
          text: this.t(this.playing ? "component.player.playing" : "component.player.paused", {
            current: formatClock(this.current),
            total: formatClock(this.duration),
          }),
        }
      : null;
    const pendingNote = pending
      ? html`<span class="pending" role="status">
          ${icon(mdiTimerSand)}<span>${this.t("component.player.pending")}</span>
        </span>`
      : nothing;
    const button = canPlay
      ? html`<span class="button" part="button" aria-hidden="true">${icon(this.playing ? mdiPause : mdiPlay)}</span>`
      : nothing;

    const body = image
      ? html`
          <img
            class="spectrogram"
            alt=""
            draggable="false"
            decoding="async"
            src=${signedSrc(this.spectrogram, this.hass)}
            @bn-media-state=${this.onImageState}
          />
          ${pendingNote}
          ${canPlay && this.hasStarted ? html`<span class="playhead" part="playhead"></span>` : nothing}
          ${button}
          ${canPlay && time ? html`<span class="time" part="time">${time}</span>` : nothing}
        `
      : html`
          ${pending
            ? pendingNote
            : html`${button}
                <span class="rail"><span class="rail-fill"></span></span>
                ${time ? html`<span class="time" part="time">${time}</span>` : nothing}`}
        `;

    return html`
      <div
        class="surface ${image ? "band" : "bar"}"
        part=${image ? "band" : "bar"}
        data-image=${this.imageState}
        role=${slider?.role ?? (image && !pending ? "img" : nothing)}
        tabindex=${slider?.tabindex ?? nothing}
        aria-label=${slider || !image ? label : this.t("component.player.spectrogram", { label })}
        aria-valuemin=${slider?.min ?? nothing}
        aria-valuemax=${slider?.max ?? nothing}
        aria-valuenow=${slider?.now ?? nothing}
        aria-valuetext=${slider?.text ?? nothing}
        aria-disabled=${this.disabled && this.audioUsable ? "true" : nothing}
        @click=${this.onClick}
        @keydown=${this.onKeydown}
      >
        ${body}
      </div>
      ${audio}
    `;
  }
}

defineElement("bn-spectrogram-player", BnSpectrogramPlayer);
