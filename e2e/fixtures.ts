import { expect, test as base, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

export { expect } from "@playwright/test";
export type { Page } from "@playwright/test";

// Keep the narrow regression checks in ordinary projects. The audit repeats them at both widths.
export async function setCompactViewport(page: Page, height = 720) {
  if (process.env.V1_AUDIT !== "1") await page.setViewportSize({ width: 320, height });
}

export const test = base.extend({
  page: async ({ page }, providePage) => {
    if (process.env.V1_AUDIT !== "1") return providePage(page);
    const issues: string[] = [];
    page.on("pageerror", error => issues.push(error.message));
    page.on("console", message => {
      if (/hydrat(?:ion|ed|ing) (?:failed|error|mismatch)|hydrated but|server rendered HTML|did not match|react\.dev\/errors\/(?:418|423|425)/i.test(message.text())) {
        issues.push(message.text().slice(0, 1500));
      }
    });
    await page.route("https://generativelanguage.googleapis.com/**", route => {
      issues.push("Unexpected browser Gemini request");
      return route.abort();
    });
    await providePage(page);
    if (!page.isClosed() && page.url() !== "about:blank") {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
        { message: "Page must fit the viewport" }).toBeLessThanOrEqual(0);
    }
    expect(issues, "Unhandled errors, hydration diagnostics or live AI").toEqual([]);
  },
  extraHTTPHeaders: async ({ baseURL, extraHTTPHeaders }, provideHeaders) => {
    const hostname = baseURL && new URL(baseURL).hostname;
    if (hostname !== "localhost" && hostname !== "127.0.0.1" && hostname !== "[::1]") {
      await provideHeaders(extraHTTPHeaders);
      return;
    }

    // Separate synthetic browser clients on loopback while the real limiter runs.
    const suffix = randomUUID().split("-").slice(0, 4).join("").match(/.{4}/g)?.join(":");
    await provideHeaders({ ...extraHTTPHeaders, "x-forwarded-for": `2001:db8::${suffix}` });
  },
});
