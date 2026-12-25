import { test, expect, type Page } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

async function stored(page: Page) {
  return page.evaluate(() => {
    const items = JSON.parse(localStorage.getItem("yomirra-history") ?? "{}").state?.items ?? {};
    return Object.values(items)[0] as { pageIndex?: number; offsetRatio?: number } | undefined;
  });
}

async function readAt(page: Page, index: number, ratio: number) {
  const image = page.locator('.reader-page-container[data-page-index="' + index + '"]');
  await expect(image).toHaveAttribute("data-load-state", "decoded", { timeout: 30_000 });
  await image.evaluate((el, ratio) => {
    const rect = el.getBoundingClientRect();
    window.scrollBy({ top: rect.top + rect.height * ratio - window.innerHeight / 2, behavior: "instant" });
  }, ratio);
  await expect.poll(async () => (await stored(page))?.pageIndex).toBe(index);
  await expect.poll(async () => (await stored(page))?.offsetRatio).toBeCloseTo(ratio, 2);
}

async function checkPosition(page: Page, index: number, ratio: number) {
  const image = page.locator('.reader-page-container[data-page-index="' + index + '"]');
  await expect(image).toHaveAttribute("data-load-state", "decoded", { timeout: 30_000 });
  await expect.poll(() => image.evaluate((el, ratio) => {
    const rect = el.getBoundingClientRect();
    return Math.abs(rect.top + rect.height * ratio - window.innerHeight / 2);
  }, ratio), { timeout: 10_000 }).toBeLessThan(3);
}

test("Lanjut baca returns to the same panel after a change in viewport size", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { format: "manhwa", pages: 16 }, async main => {
    const destination = process.env.V1_AUDIT === "1" ? page.viewportSize()! : { width: 620, height: 820 };
    await page.setViewportSize({ width: 390, height: 720 });
    await page.request.get("/bookmark");
    await page.goto(main.path());
    await readAt(page, 4, 0.73);
    // Leaving during the first lazy module download can trigger a Next dev reload in WebKit.
    await page.waitForLoadState("networkidle");
    await page.goto("/bookmark");
    const resume = page.getByRole("link", { name: /Lanjut baca Komik uji shinigami/i });
    await expect(resume).toBeVisible({ timeout: 25_000 });
    await page.setViewportSize(destination);
    await page.waitForLoadState("networkidle");
    await expect(resume).toHaveAttribute("href", main.path() + "?returnTo=%2Fbookmark");
    await resume.press("Enter");
    await expect(page).toHaveURL(url => url.pathname === main.path(), { timeout: 20_000 });
    await checkPosition(page, 4, 0.73);
  });
});

test("a single long image resumes inside the first row after decode", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { format: "manhua", pages: 1 }, async main => {
    const tall = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="1400"><rect width="100" height="1400"/></svg>';
    for (const url of ["**/api/proxy/image?**", "https://example.test/**"]) {
      await page.route(url, route => route.fulfill({ contentType: "image/svg+xml", body: tall }));
    }
    await page.goto(main.path());
    await expect.poll(() => page.locator(".reader-page-container").evaluate(el =>
      Math.round(el.getBoundingClientRect().height / el.getBoundingClientRect().width * 100))).toBe(1400);
    await readAt(page, 1, 0.46);
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect.poll(async () => (await stored(page))?.offsetRatio).toBeCloseTo(0.46, 2);
    await checkPosition(page, 1, 0.46);
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Dari gambar 1." })).toHaveCount(0, { timeout: 6000 });
    await checkPosition(page, 1, 0.46);
  });
});
