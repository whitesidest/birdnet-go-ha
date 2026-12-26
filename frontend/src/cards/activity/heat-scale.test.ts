/**
 * The heat scale's contrast and ordering, validated on Home Assistant's
 * default light and dark themes and the other theme combinations of
 * architecture.md §17.2 (F5 re-runs the validation as a unit test).
 */
import { describe, expect, it } from "vitest";
import { THEMES } from "../../demo/themes";
import { contrast, heatScale, mixOklab, oklch, validateHeatScale, type ThemeColors } from "./heat-scale";

const fromDemo = (name: "light" | "dark"): ThemeColors => ({
  primary: THEMES[name]["--primary-color"] as string,
  text: THEMES[name]["--primary-text-color"] as string,
  surface: THEMES[name]["--card-background-color"] as string,
});

const THEME_CASES: [string, ThemeColors][] = [
  ["default light", fromDemo("light")],
  ["default dark", fromDemo("dark")],
  ["light, #009ac7", { primary: "#009ac7", text: "#212121", surface: "#ffffff" }],
  ["dark, #009ac7", { primary: "#009ac7", text: "#e1e1e1", surface: "#1c1c1c" }],
  ["light, orange", { primary: "#ff9800", text: "#212121", surface: "#fafafa" }],
  ["dark, violet", { primary: "#bb86fc", text: "#e1e1e1", surface: "#121212" }],
];

describe("heat scale", () => {
  it("mixes in OKLab the way color-mix does", () => {
    expect(mixOklab("#ff0000", 1, "#0000ff")).toBe("#ff0000");
    expect(mixOklab("#ff0000", 0, "#0000ff")).toBe("#0000ff");
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("reproduces the accents of §17.2 for the default themes", () => {
    const light = heatScale(fromDemo("light"));
    expect(light.accent).toBe("#2b6f99");
    expect(contrast(light.accent, "#ffffff")).toBeCloseTo(5.47, 1);
    const dark = heatScale(fromDemo("dark"));
    expect(dark.accent).toBe("#7ec1ee");
    expect(contrast(dark.accent, "#1c1c1c")).toBeCloseTo(8.72, 1);
  });

  it.each(THEME_CASES)("passes every ordinal check in %s", (_name, theme) => {
    const { ok, checks, scale } = validateHeatScale(theme);
    expect(checks.filter((c) => !c.pass), JSON.stringify(checks)).toEqual([]);
    expect(ok).toBe(true);
    // More birds is more ink in both modes: steps move away from the surface.
    const fromSurface = scale.steps.slice(1).map((c) => contrast(c, theme.surface));
    for (let i = 1; i < fromSurface.length; i++) expect(fromSurface[i]).toBeGreaterThan(fromSurface[i - 1] ?? 0);
  });

  it("fails a scale whose steps are too close, so the check has teeth", () => {
    // A primary almost equal to the surface leaves no room for four steps.
    const { ok, checks } = validateHeatScale({ primary: "#f4f4f4", text: "#ffffff", surface: "#ffffff" });
    expect(ok).toBe(false);
    expect(checks.find((c) => c.name === "Adjacent ΔL")?.pass).toBe(false);
    expect(oklch("#ffffff")[0]).toBeCloseTo(1, 3);
  });
});
