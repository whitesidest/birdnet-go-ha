/**
 * The demo dashboard loads in both themes at phone and desktop width with no
 * horizontal overflow and no console errors.
 */
import { expect, test } from "@playwright/test";
import { busy, openDemo } from "./demo";

for (const theme of ["light", "dark"]) {
  for (const width of [390, 1400]) {
    test(`dashboard, ${theme}, ${width} px`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      page.on("pageerror", (err) => errors.push(err.message));

      await page.setViewportSize({ width, height: 900 });
      await openDemo(page, { view: "dashboard", theme });

      const cards = page.locator("ha-card");
      await expect(cards.first()).toBeVisible();
      // All six BirdNET-Go cards reach a loaded state.
      await expect(page.locator(".bn-container[data-state='ready']")).toHaveCount(6);
      await expect(busy(page)).toHaveCount(0);

      // Nothing scrolls sideways: not the page, and no card sticks out of it.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      for (const box of await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
      }

      expect(errors).toEqual([]);
    });
  }
}
