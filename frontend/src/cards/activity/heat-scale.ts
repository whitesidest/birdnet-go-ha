/**
 * The heat scale of architecture.md §17.2, computed the way the browser
 * computes it (`color-mix(in oklab, …)`), and the ordinal-ramp checks the
 * scale has to pass in every theme: one hue, lightness monotone with steps
 * at least 0.06 apart in OKLCH L, and the lightest step at 2:1 or more
 * against the card surface. The checks mirror the data-viz palette
 * validator's ordinal mode, so the tests can run them on any theme.
 *
 * Used by the tests and kept beside the card so the numbers in §17.2 stay
 * reproducible; nothing here runs in the dashboard.
 */

type Rgb = [number, number, number];
type Lab = [number, number, number];

const s2lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lin2s = (c: number) => {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};

export function hexToRgb(hex: string): Rgb {
  const h = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`Not a #rrggbb colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
}

export function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function hexToOklab(hex: string): Lab {
  const [r, g, b] = hexToRgb(hex).map(s2lin) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToHex([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return rgbToHex([
    lin2s(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    lin2s(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    lin2s(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]);
}

/** `color-mix(in oklab, a p%, b)` for opaque colours, `p` from 0 to 1. */
export function mixOklab(a: string, p: number, b: string): string {
  const x = hexToOklab(a);
  const y = hexToOklab(b);
  return oklabToHex([0, 1, 2].map((i) => (x[i] as number) * p + (y[i] as number) * (1 - p)) as Lab);
}

/** OKLCH lightness, chroma and hue (degrees). */
export function oklch(hex: string): [number, number, number] {
  const [L, a, b] = hexToOklab(hex);
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return [L, Math.hypot(a, b), hue < 0 ? hue + 360 : hue];
}

const luminance = (hex: string) => {
  const [r, g, b] = hexToRgb(hex).map(s2lin) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2 contrast ratio. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The theme variables the scale is derived from. */
export interface ThemeColors {
  primary: string;
  text: string;
  surface: string;
}

/** `--bn-accent`, `--bn-track` and `--bn-heat-0` to `--bn-heat-4` for a theme. */
export interface HeatScale {
  accent: string;
  track: string;
  /** Index 0 to 4. */
  steps: string[];
}

/** The mix percentages of `--bn-heat-1` to `--bn-heat-4` in tokens.ts. */
export const HEAT_MIX = [0.52, 0.68, 0.84, 1] as const;

export function heatScale(theme: ThemeColors): HeatScale {
  const accent = mixOklab(theme.primary, 0.6, theme.text);
  const track = mixOklab(theme.text, 0.08, theme.surface);
  return {
    accent,
    track,
    steps: [track, ...HEAT_MIX.map((p) => (p === 1 ? accent : mixOklab(accent, p, theme.surface)))],
  };
}

export const ORDINAL_MIN_DL = 0.06;
export const LIGHT_END_FLOOR = 2;
export const MAX_HUE_SPREAD = 40;
/** The darkest step is also the bar colour: a graphical object needs 3:1. */
export const MARK_CONTRAST = 3;

export interface ScaleCheck {
  name: string;
  pass: boolean;
  detail: string;
}

/**
 * The ordinal checks on steps 1 to 4, plus two that a heatmap adds: the
 * empty cell (step 0) must be distinguishable from step 1, and the darkest
 * step, which is also the bar colour, must reach 3:1 as a mark.
 */
export function validateHeatScale(theme: ThemeColors): { ok: boolean; checks: ScaleCheck[]; scale: HeatScale } {
  const scale = heatScale(theme);
  const ramp = scale.steps.slice(1);
  const Ls = ramp.map((c) => oklch(c)[0]);
  const checks: ScaleCheck[] = [];

  const asc = Ls.every((l, i) => i === 0 || l > (Ls[i - 1] as number));
  const desc = Ls.every((l, i) => i === 0 || l < (Ls[i - 1] as number));
  checks.push({ name: "Lightness monotone", pass: asc || desc, detail: Ls.map((l) => l.toFixed(3)).join(" → ") });

  const gaps = Ls.slice(1).map((l, i) => Math.abs(l - (Ls[i] as number)));
  const minGap = Math.min(...gaps);
  checks.push({ name: "Adjacent ΔL", pass: minGap >= ORDINAL_MIN_DL, detail: `smallest ${minGap.toFixed(3)}` });

  const lightEnd = contrast(ramp[0] as string, theme.surface);
  checks.push({
    name: "Light-end contrast",
    pass: lightEnd >= LIGHT_END_FLOOR,
    detail: `${ramp[0]} at ${lightEnd.toFixed(2)}:1`,
  });

  const hues = ramp.map((c) => oklch(c)[2]);
  let spread = Math.max(...hues) - Math.min(...hues);
  if (spread > 180) spread = 360 - spread;
  checks.push({ name: "Single hue", pass: spread <= MAX_HUE_SPREAD, detail: `spread ${spread.toFixed(1)}°` });

  const zeroGap = Math.abs((Ls[0] as number) - oklch(scale.track)[0]);
  checks.push({ name: "Empty vs step 1 ΔL", pass: zeroGap >= ORDINAL_MIN_DL, detail: zeroGap.toFixed(3) });

  const mark = contrast(scale.accent, theme.surface);
  checks.push({ name: "Darkest step as mark", pass: mark >= MARK_CONTRAST, detail: `${mark.toFixed(2)}:1` });

  return { ok: checks.every((c) => c.pass), checks, scale };
}
