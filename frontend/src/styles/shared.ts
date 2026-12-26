/**
 * Shared card styles (architecture.md §17.3, §17.4, §17.6): the type scale,
 * the card frame and its container, focus rings, skeleton blocks, the
 * offline notice and the error layout.
 */
import { css } from "lit";

export const typography = css`
  .bn-hero-name {
    font-size: var(--bn-hero-size, 22px);
    line-height: var(--bn-hero-line, 28px);
    font-weight: 500;
  }
  .bn-figure {
    font-size: 28px;
    line-height: 32px;
    font-weight: 500;
    font-variant-numeric: proportional-nums;
  }
  .bn-primary {
    font-size: 16px;
    line-height: 22px;
    font-weight: 400;
  }
  .bn-body {
    font-size: 14px;
    line-height: 20px;
    font-weight: 400;
  }
  .bn-caption {
    font-size: 12px;
    line-height: 16px;
    font-weight: 400;
  }
  .bn-scientific {
    font-style: italic;
    color: var(--bn-text-2);
  }
  .bn-secondary {
    color: var(--bn-text-2);
  }
  .bn-num {
    font-variant-numeric: tabular-nums;
  }
  .bn-wrap {
    overflow-wrap: anywhere;
  }
  /*
   * The hero size steps down at narrow width (§17.3). It is set as custom
   * properties so shared components inside the card (bn-species-name) follow
   * it without measuring anything themselves.
   */
  @container bn (max-width: 339px) {
    .bn-content,
    .bn-notice {
      --bn-hero-size: 20px;
      --bn-hero-line: 26px;
    }
  }
`;

export const utilities = css`
  .bn-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  :focus-visible {
    outline: 2px solid var(--bn-accent);
    outline-offset: 2px;
  }
  .bn-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--bn-gap-s);
    min-height: 44px;
    min-width: 44px;
    padding: 0 12px;
    border: none;
    border-radius: var(--bn-radius-image);
    background: none;
    color: var(--bn-accent);
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    text-decoration: none;
  }
  .bn-button:hover {
    background: var(--bn-accent-wash);
  }
  .bn-button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .bn-rule {
    border: none;
    border-top: 1px solid var(--bn-rule);
    margin: 0;
  }
  /* A region that runs edge to edge, through the card padding. */
  .bn-bleed {
    margin-inline: calc(-1 * var(--bn-gap));
  }
`;

export const cardFrame = css`
  :host {
    display: block;
  }
  ha-card {
    height: 100%;
    overflow: hidden;
    color: var(--bn-text);
  }
  .bn-container {
    container: bn / inline-size;
  }
  .bn-content {
    display: flex;
    flex-direction: column;
    gap: var(--bn-gap);
    padding: var(--bn-gap);
    min-width: 0;
  }
  .bn-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--bn-gap-s);
    padding: var(--bn-gap) var(--bn-gap) 0;
  }
  .bn-header + .bn-content,
  .bn-header + .bn-notice {
    padding-top: 12px;
  }
  .bn-title {
    margin: 0;
    font-size: 16px;
    line-height: 22px;
    font-weight: 500;
    overflow-wrap: anywhere;
  }

  /* Loading skeleton (§17.6): blocks in --bn-track, no spinner. */
  .bn-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--bn-gap-s);
  }
  .bn-block {
    background: var(--bn-track);
    border-radius: 4px;
    height: 16px;
  }
  .bn-block.short {
    width: 40%;
  }
  .bn-block.medium {
    width: 70%;
  }
  .bn-block.tall {
    height: 64px;
    border-radius: var(--bn-radius-image);
  }

  /* Offline and reconnecting (§17.6). */
  .bn-notice {
    display: flex;
    align-items: flex-start;
    gap: var(--bn-gap-s);
    padding: var(--bn-gap) var(--bn-gap) 0;
    font-size: 14px;
    line-height: 20px;
  }
  .bn-notice ha-icon,
  .bn-notice .bn-icon {
    color: var(--bn-warn);
    flex: none;
    --mdc-icon-size: 20px;
  }
  .bn-notice .bn-notice-text {
    display: flex;
    flex-direction: column;
    max-width: 60ch;
  }
  .bn-stale {
    opacity: 0.6;
  }

  /* Error and empty (§17.6). */
  .bn-message {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--bn-gap-s);
    max-width: 60ch;
    font-size: 14px;
    line-height: 20px;
    color: var(--bn-text-2);
  }
  .bn-message .bn-icon {
    color: var(--bn-bad);
    --mdc-icon-size: 24px;
  }
  .bn-message .bn-button {
    margin-inline-start: -12px;
  }
  .bn-message p {
    margin: 0;
    color: var(--bn-text);
  }
  .bn-empty {
    margin: 0;
    max-width: 60ch;
    font-size: 14px;
    line-height: 20px;
    color: var(--bn-text-2);
  }

  @media (prefers-reduced-motion: reduce) {
    * {
      transition: none !important;
      animation: none !important;
    }
  }
`;

/** Everything a card needs besides its own styles. */
export const sharedStyles = [typography, utilities, cardFrame];
