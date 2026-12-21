import { test, expect } from "./fixtures";
import { withReader } from "./reader-fixture";
import { prepareTitleSearch } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("an announcement and a one-page update stay readable without inflating the backlog", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged", chapters: [12, 11, 10], pageCounts: [1, 1, 4], stubRelated: true,
    chapterTitles: ["Chapter 12 - Hiatus"] }, async main => {
    // Compile the detail route before WebKit opens Bookmark to avoid a Next dev full reload.
    const detail = "/manga/" + main.sourceId + "/" + main.id;
    const response = await page.request.get(detail);
    expect(response.ok()).toBe(true);
    await response.dispose();
    await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [] } }));
    await page.goto("/api/health");
    await page.evaluate(({ sourceId, mangaId, latestChapterId }) => {
      const item = { id: "saved", sourceId, mangaId, title: "Komik uji shinigami", coverUrl: "/cover.png",
        isBookmarked: true, addedAt: "2026-01-01", updatedAt: "2026-01-01" };
      const saved = { sourceId, mangaId, mangaTitle: item.title, latestChapterId, latestChapterNumber: 10,
        savedTitleId: item.id, seenAt: "2026-01-01", detectedAt: "2026-01-01" };
      localStorage.setItem("yomirra-settings", JSON.stringify({ state: { checkOnAppStart: true }, version: 7 }));
      localStorage.setItem("yomirra-library", JSON.stringify({ state: { items: { saved: item } }, version: 1 }));
      localStorage.setItem("yomirra-updates", JSON.stringify({ state: { items: { saved } }, version: 2 }));
    }, { sourceId: main.sourceId, mangaId: main.id, latestChapterId: main.chapters[2].id });
    await page.setViewportSize({ width: 320, height: 720 });
    const manifest = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith("/chapters/" + main.chapters[1].id + "/pages"), { timeout: 45_000 });
    await page.goto("/bookmark?tab=collection");
    expect((await manifest).status()).toBe(200);
    await expect.poll(async () => page.evaluate(() =>
      JSON.parse(localStorage.getItem("yomirra-updates")!).state.items.saved
    ), { timeout: 25_000 }).toEqual(expect.objectContaining({ unreadChapters: [[null, 10]], latestChapterId: main.chapters[2].id }));
    await expect(page.getByTestId("unread-chapters")).toHaveText("1", { timeout: 30_000 });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-updates")!).state.items.saved);
    expect(saved.latestChapterId).toBe(main.chapters[2].id);
    expect(saved.shortChapterKeys).toHaveLength(1);
    expect(saved.seenAt).toBeTruthy();
    await page.waitForLoadState("networkidle");
    await page.goto(detail);
    for (const chapter of main.chapters.slice(0, 2)) {
      const link = page.getByRole("link", { name: "Baca Info: " + chapter.title });
      const pill = link.getByText("Info", { exact: true });
      await expect(pill).toBeVisible({ timeout: 25_000 });
      expect(await pill.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12);
      await expect(link.getByText("Baru")).toHaveCount(0);
    }
    await page.getByRole("link", { name: "Baca Info: Chapter 11" }).press("Enter");
    await expect(page).toHaveURL(url => url.pathname === main.path(1), { timeout: 30_000 });
    await page.getByRole("button", { name: "Daftar chapter" }).press("Enter");
    const drawer = page.getByRole("dialog", { name: "Daftar chapter" });
    await expect(drawer.getByRole("button", { name: /Chapter 11, Info/ })).toBeVisible();
    await drawer.getByRole("button", { name: "Chapter 12, Info" }).press("Enter");
    await expect(page).toHaveURL(url => url.pathname === main.path(0), { timeout: 30_000 });
  });
});

test("the notice filter is enabled by default and the keyboard opt-out persists", async ({ page }) => {
  await prepareTitleSearch(page);
  await page.goto("/settings#pembaruan");
  const filter = page.getByRole("checkbox", { name: "Abaikan pengumuman dan promo" });
  await expect(filter).toBeChecked({ timeout: 25_000 });
  await page.waitForLoadState("networkidle");
  await filter.press("Space");
  await expect(filter).not.toBeChecked();
  await page.reload();
  await expect(filter).not.toBeChecked({ timeout: 20_000 });
});

test("the detail error boundary retains retry and search actions", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { malformedTitle: true, stubRelated: true }, async main => {
    await page.goto("/manga/" + main.sourceId + "/" + main.id);
    await expect(page.getByText("Detail komik belum bisa dimuat", { exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
    await expect(page.getByRole("link", { name: "Cari komik lain" })).toHaveAttribute("href", "/search");
  });
});
