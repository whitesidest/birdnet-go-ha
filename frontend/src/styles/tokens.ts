/**
 * Design tokens (architecture.md §17.2), derived from Home Assistant theme
 * variables so they follow any theme. Every card and shared component
 * includes these in its `static styles`.
 */
import { css } from "lit";

export const tokens = css`
  :host {
    --bn-surface: var(--ha-card-background, var(--card-background-color, #fff));
    --bn-text: var(--primary-text-color);
    --bn-text-2: var(--secondary-text-color);
    --bn-rule: var(--divider-color);
    --bn-accent: color-mix(in oklab, var(--primary-color) 60%, var(--primary-text-color));
    --bn-accent-wash: color-mix(in oklab, var(--bn-accent) 14%, var(--bn-surface));
    --bn-track: color-mix(in oklab, var(--primary-text-color) 8%, var(--bn-surface));

    /* Sequential scale for heat cells: more detections, more accent. */
    --bn-heat-0: var(--bn-track);
    --bn-heat-1: color-mix(in oklab, var(--bn-accent) 52%, var(--bn-surface));
    --bn-heat-2: color-mix(in oklab, var(--bn-accent) 68%, var(--bn-surface));
    --bn-heat-3: color-mix(in oklab, var(--bn-accent) 84%, var(--bn-surface));
    --bn-heat-4: var(--bn-accent);

    --bn-good: var(--success-color);
    --bn-warn: var(--warning-color);
    --bn-bad: var(--error-color);

    --bn-radius: var(--ha-card-border-radius, 12px);
    --bn-radius-image: 8px;
    --bn-gap: 16px; /* card padding and the gap between regions */
    --bn-gap-s: 8px;

    --bn-duration: 200ms;

    /*
     * Ink on top of media. A spectrogram is an image with its own colours
     * (dark, whatever the theme), so the marks drawn over it cannot follow
     * the theme. Themes may override the three --birdnet-go-* variables.
     */
    --bn-on-media: var(--birdnet-go-on-media-color, #fff);
    --bn-media-ink: var(--birdnet-go-media-ink-color, #14171a);
    --bn-media-scrim: var(--birdnet-go-media-scrim-color, rgb(0 0 0 / 0.64));
  }

  @supports not (color: color-mix(in oklab, red, blue)) {
    :host {
      --bn-accent: var(--primary-color);
      --bn-accent-wash: rgba(var(--rgb-primary-color, 3, 169, 244), 0.14);
      --bn-track: rgba(var(--rgb-primary-text-color, 33, 33, 33), 0.08);
      --bn-heat-1: rgba(var(--rgb-primary-color, 3, 169, 244), 0.3);
      --bn-heat-2: rgba(var(--rgb-primary-color, 3, 169, 244), 0.5);
      --bn-heat-3: rgba(var(--rgb-primary-color, 3, 169, 244), 0.75);
      --bn-heat-4: var(--primary-color);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    :host {
      --bn-duration: 0ms;
    }
  }
`;

/** Number of steps on the heat scale above zero (`--bn-heat-1` to `-4`). */
export const HEAT_STEPS = 4;

/**
 * The heat step (0 to 4) for `value` on a scale whose top is `max`. Zero
 * stays 0; any non-zero value is at least step 1, so a single detection is
 * always visible.
 */
export function heatStep(value: number, max: number): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(HEAT_STEPS, Math.max(1, Math.ceil((value / max) * HEAT_STEPS)));
}
