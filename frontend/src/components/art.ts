/**
 * The two drawings the cards use: the bird glyph that stands in for a
 * missing photo, and the empty-state picture of a bird on a silent
 * sonogram. Both are drawn in `currentColor`, so they follow the theme.
 */
import { svg, type SVGTemplateResult } from "lit";

/** A perched songbird in profile, on a 24 × 24 grid. */
export const BIRD_BODY =
  "M21.7 7.9 18.7 6.5C18.1 4.7 16.4 3.6 14.6 3.9 12.9 4.2 11.8 5.4 11.5 7 8.9 7.6 6.6 9.4 5.4 11.9L1.5 17.3 3 18.5 7.3 15.5C8.7 17.2 11 18 13.2 17.6 16.2 17 18.2 14.4 18.4 11.4 18.5 10.4 18.6 9.7 18.8 9.1ZM15.7 6.1A.8.8 0 1 0 15.7 7.7.8.8 0 1 0 15.7 6.1Z";
export const BIRD_LEGS = "M11.4 17.3V20.5M13.9 17.1V20.5";

/** The bird glyph alone. Decorative: give the parent a label if it needs one. */
export function birdGlyph(): SVGTemplateResult {
  return svg`<svg class="bn-bird" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d=${BIRD_BODY} fill="currentColor" fill-rule="evenodd"></path>
    <path d=${BIRD_LEGS} fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round"></path>
  </svg>`;
}

/**
 * Empty-state art: the bird perched on a sonogram that shows nothing but a
 * quiet noise floor. 144 × 72.
 */
export function quietBirdArt(): SVGTemplateResult {
  // A flat line of short ticks: silence, drawn the way the product draws sound.
  const ticks: SVGTemplateResult[] = [];
  const heights = [2, 3, 2, 2, 4, 2, 3, 2, 2, 2, 3, 2, 5, 3, 2, 2, 3, 2, 2, 4, 2, 2, 3, 2, 2, 3, 4, 2, 2, 3, 2, 2, 2, 3, 2, 2];
  heights.forEach((h, i) => {
    ticks.push(svg`<rect x=${i * 4} y=${64 - h} width="2" height=${h} rx="1"></rect>`);
  });
  return svg`<svg class="bn-quiet-bird" viewBox="0 0 144 72" width="144" height="72" aria-hidden="true" focusable="false">
    <g class="floor" fill="currentColor">${ticks}</g>
    <g class="bird" transform="translate(18 9.6) scale(2.4)">
      <path d=${BIRD_BODY} fill="currentColor" fill-rule="evenodd"></path>
      <path d=${BIRD_LEGS} fill="none" stroke="currentColor" stroke-width="0.9" stroke-linecap="round"></path>
    </g>
  </svg>`;
}
