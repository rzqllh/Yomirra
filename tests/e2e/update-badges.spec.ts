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
      await expect(page.locator('a[aria-description="3 chapter belum dibaca"]')).toBeVisible();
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
