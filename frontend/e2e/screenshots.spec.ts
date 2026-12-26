/**
 * The README screenshots, written to docs/images (`npm run screenshots`).
 *
 * Deterministic: the demo's fixture data only, a fixed clock and time zone,
 * reduced motion and finished animations. Text is drawn with the machine's
 * system font, so another OS can produce slightly different pixels.
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { busy, openDemo, settleMedia } from "./demo";

/** A spring morning in the fixtures' time zone (America/Chicago). */
const NOW = new Date("2026-05-16T09:42:00-05:00");

const OUT = fileURLToPath(new URL("../../docs/images/", import.meta.url));

async function open(page: Page, params: Record<string, string>): Promise<void> {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
  await openDemo(page, params);
  // First snapshot (250 ms), pending detection (1.5 s), a few level frames.
  // Short of the demo's first live detection (12 s).
  await page.clock.runFor(3_000);
  await expect(busy(page)).toHaveCount(0);
  await settleMedia(page);
  // Spectrograms and media signing finish on animation frames.
  await page.clock.runFor(1_000);
  await settleMedia(page);
}

/** Quantise to a palette: a third of the size with no visible difference in flat UI. */
async function save(name: string, png: Buffer): Promise<void> {
  const small = await sharp(png).png({ palette: true, quality: 92, effort: 10, compressionLevel: 9 }).toBuffer();
  await writeFile(`${OUT}${name}.png`, small);
}

const shot = { animations: "disabled", caret: "hide" } as const;

for (const theme of ["light", "dark"]) {
  test(`dashboard-${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await open(page, { view: "dashboard", theme });
    await save(`dashboard-${theme}`, await page.screenshot({ ...shot, fullPage: true }));
  });
}

test.describe("at 2x", () => {
  test.use({ deviceScaleFactor: 2 });

  test("dashboard-phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, { view: "dashboard", theme: "light" });
    await save("dashboard-phone", await page.screenshot(shot));
  });

  for (const key of ["detection", "species", "sources", "activity", "stats", "server"]) {
    test(`card ${key}`, async ({ page }) => {
      await page.setViewportSize({ width: 1400, height: 1200 });
      await open(page, { theme: "light", width: "420" });
      const card = page.locator(`birdnet-go-${key}-card`);
      await save(key, await card.screenshot(shot));
    });
  }

  test("species-dialog", async ({ page }) => {
    // Over the dashboard, tall enough to show the recordings under the charts.
    await page.setViewportSize({ width: 800, height: 1100 });
    await open(page, { view: "dashboard", theme: "light" });
    await page.locator("birdnet-go-species-card button.row").first().click();
    await page.clock.runFor(1_000);
    await expect(busy(page)).toHaveCount(0);
    await settleMedia(page);
    await page.clock.runFor(1_000);
    await settleMedia(page);
    await save("species-dialog", await page.screenshot(shot));
  });
});
