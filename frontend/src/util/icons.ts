/**
 * Inline icon paths (Material Design Icons, Apache 2.0), so cards do not
 * depend on `ha-icon` loading and the demo page needs no icon set.
 */
import { svg, type SVGTemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";

export const mdiAlertCircleOutline =
  "M11,15H13V17H11V15M11,7H13V13H11V7M12,2C6.47,2 2,6.5 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M12,20A8,8 0 0,1 4,12A8,8 0 0,1 12,4A8,8 0 0,1 20,12A8,8 0 0,1 12,20Z";
export const mdiAlert = "M13,14H11V10H13M13,18H11V16H13M1,21H23L12,2L1,21Z";

/** A 24 × 24 icon from an SVG path; size follows `--mdc-icon-size`. */
export function icon(path: string, label?: string): SVGTemplateResult {
  return svg`<svg class="bn-icon" viewBox="0 0 24 24" width="24" height="24"
    style="width: var(--mdc-icon-size, 24px); height: var(--mdc-icon-size, 24px); fill: currentColor; flex: none;"
    role=${label ? "img" : "presentation"} aria-hidden=${label ? "false" : "true"}
    aria-label=${ifDefined(label)}><path d=${path}></path></svg>`;
}
