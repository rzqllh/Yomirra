import { setCompactViewport, test, expect } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
const bookmark = "/bookmark?tab=collection";

test("background scan counts real releases and verified reader completion clears the badge", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged", chapters: [5, 3.5, 3], pages: 3 }, async main => {
    await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [] } }));
    await page.goto("/api/health");
    await page.evaluate(({ sourceId, mangaId }) => {
      const item = { id: "saved", sourceId, mangaId, title: "Komik uji shinigami", coverUrl: "/cover.png",
        isBookmarked: true, addedAt: "2026-01-01", updatedAt: "2026-01-01" };
      localStorage.setItem("yomirra-settings", JSON.stringify({ state: { checkOnAppStart: true }, version: 7 }));
      localStorage.setItem("yomirra-library", JSON.stringify({ state: { items: { saved: item } }, version: 1 }));
    }, { sourceId: main.sourceId, mangaId: main.id });
    await setCompactViewport(page);
    await page.goto(bookmark);
    const badge = page.getByTestId("unread-chapters");
    await expect(badge).toHaveText("3", { timeout: 30_000 });
    const initialViewport = page.viewportSize()!;
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(badge).toBeVisible();
      await expect(page.locator('a[aria-description$="3 chapter belum dibaca"]')).toBeVisible();
      expect(await badge.evaluate(node => {
        const rect = node.getBoundingClientRect();
        const frame = node.parentElement!.getBoundingClientRect();
        return parseFloat(getComputedStyle(node).fontSize) >= 12 && rect.left >= frame.left &&
          rect.right <= frame.right + 1 && document.documentElement.scrollWidth <= innerWidth;
      })).toBe(true);
    }
    await page.setViewportSize(initialViewport);
    await page.waitForLoadState("networkidle");
    await page.goto(main.path());
    const range = page.getByRole("slider", { name: "Pindah halaman" });
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 1 dari 3", { timeout: 25_000 });
    await expect(page.locator(".reader-page-container")).toHaveAttribute("data-load-state", "decoded");
    const unread = () => page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-updates")!).state.items.saved.unreadChapters);
    expect(await unread()).toHaveLength(3);
    await page.keyboard.press("ArrowLeft");
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 2 dari 3");
    await expect(page.locator(".reader-page-container")).toHaveAttribute("data-load-state", "decoded");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(unread).toEqual([]);
    await page.waitForLoadState("networkidle");
    await page.goto(bookmark);
    await expect(page.getByRole("button", { name: "Opsi lainnya" })).toBeVisible({ timeout: 25_000 });
    await expect(badge).toHaveCount(0);
  });
});

test("failed Updates refresh preserves saved history and retries the same work", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { chapters: [3, 2], pages: 3 }, async main => {
    await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [] } }));
    await page.goto("/api/health");
    const work = { id: "saved", sourceId: main.sourceId, mangaId: main.id, title: "Komik uji shinigami",
      isBookmarked: true, isNsfw: false, addedAt: "2026-01-01", updatedAt: "2026-01-01" };
    const cursor = { sourceId: main.sourceId, mangaId: main.id, mangaTitle: work.title, chapterId: main.chapters[1].id,
      chapterTitle: "Chapter 2", pageIndex: 2, offsetRatio: 0.38, totalPages: 3, readAt: 1767225600000 };
    await page.evaluate(({ work, cursor }) => {
      const key = [work.sourceId, work.mangaId, cursor.chapterId].join("::");
      localStorage.setItem("yomirra-library", JSON.stringify({ state: { items: { saved: work } }, version: 1 }));
      localStorage.setItem("yomirra-history", JSON.stringify({ state: { items: { [key]: cursor } }, version: 2 }));
    }, { work, cursor });
    const check = async () => {
      const snapshot = await page.evaluate(() => ["yomirra-library", "yomirra-history"].map(key =>
        Object.values(JSON.parse(localStorage.getItem(key)!).state.items)));
      expect(snapshot).toMatchObject([[{ id: work.id, mangaId: main.id, isBookmarked: true }], [cursor]]);
    };
    let failing = true;
    let attempts = 0;
    await page.route("**/api/sources/shinigami/manga/" + main.id + "/chapters**", route => {
      attempts++;
      return failing ? route.fulfill({ status: 503, json: { error: "Fixture unavailable" } })
        : route.fulfill({ json: { data: main.chapters } });
    });
    await page.goto("/updates");
    await page.getByRole("button", { name: "Perbarui", exact: true }).click();
    const error = page.getByRole("heading", { name: "1 komik gagal diperiksa" });
    await expect(error).toBeVisible({ timeout: 15000 });
    expect(attempts).toBeGreaterThan(0);
    await check();
    failing = false;
    await page.getByRole("button", { name: "Coba lagi", exact: true }).click();
    await expect(error).toBeHidden();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-updates")!).state.items.saved.latestChapterId))
      .toBe(main.chapters[0].id);
    await check();
  });
});
