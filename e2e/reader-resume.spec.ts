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

test("an interrupted page keeps the confirmed panel and saved title through retry and reload", async ({ page, baseURL }) => {
  let interrupt!: () => void;
  const release = new Promise<void>(resolve => { interrupt = resolve; });
  await withReader(page, baseURL, { format: "manhwa", pages: 12, interruptImage: { page: 5, release } }, async main => {
    await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [] } }));
    await page.goto("/api/health");
    await page.evaluate(({ sourceId, mangaId }) => {
      const saved = { id: "saved", sourceId, mangaId, title: "Komik uji shinigami", isBookmarked: true,
        addedAt: "2026-01-01", updatedAt: "2026-01-01", isNsfw: false };
      localStorage.setItem("yomirra-library", JSON.stringify({ state: { items: { saved } }, version: 1 }));
    }, { sourceId: main.sourceId, mangaId: main.id });
    const row = (n: number) => page.locator(`.reader-page-container[data-page-index="${n}"]`);
    try {
      await page.goto(main.path(), { waitUntil: "domcontentloaded" });
      await readAt(page, 4, 0.73);
      const cursor = { sourceId: main.sourceId, mangaId: main.id, chapterId: main.chapters[0].id,
        pageIndex: 4, offsetRatio: (await stored(page))!.offsetRatio };
      await page.context().setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      interrupt();
      await expect(row(5)).toContainText("Koneksi terputus");
      await expect(row(4)).toHaveAttribute("data-load-state", "decoded");
      expect(await stored(page)).toMatchObject(cursor);
      await expect(row(5).getByRole("button", { name: "Coba lagi" })).toBeVisible();
      // Reconnecting starts the retry automatically.
      const retried = page.waitForRequest(request =>
        decodeURIComponent(request.url()).includes(`/${main.chapters[0].id}/4.png`), { timeout: 8_000 });
      await page.context().setOffline(false);
      await retried;
      for (const n of [4, 5, 6]) await expect(row(n)).toHaveAttribute("data-load-state", "decoded");
      expect(await stored(page)).toMatchObject(cursor);
      await page.reload();
      await checkPosition(page, 4, 0.73);
      expect(await stored(page)).toMatchObject(cursor);
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-library")!).state.items.saved);
      expect(saved).toMatchObject({ mangaId: main.id, sourceId: main.sourceId, isBookmarked: true });
    } finally {
      interrupt();
    }
  });
});
