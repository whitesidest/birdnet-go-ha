/** Helpers shared by the specs that drive the demo page. */
import type { Page } from "@playwright/test";

/** Open the demo page without its control bar and wait until it has data. */
export async function openDemo(page: Page, params: Record<string, string>): Promise<void> {
  await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
  await page.goto(`/?${new URLSearchParams(params).toString()}`);
  await page.addStyleTag({ content: "body > header { display: none !important; }" });
}

/** Cards on the page that are still waiting for their first snapshot or command. */
export const busy = (page: Page) => page.locator("[aria-busy='true']");

/** Wait for every image to have loaded and fonts to be ready. */
export async function settleMedia(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const pending = (root: Document | ShadowRoot): boolean =>
      [...root.querySelectorAll("*")].some(
        (el) =>
          (el instanceof HTMLImageElement && Boolean(el.src) && !el.complete) ||
          (el.shadowRoot !== null && pending(el.shadowRoot)),
      );
    return !pending(document) && document.fonts.status === "loaded";
  });
}
