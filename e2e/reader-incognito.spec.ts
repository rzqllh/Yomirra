import { test, expect, type Page } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

function readingState(page: Page) {
  return page.evaluate(() => ({
    history: JSON.parse(localStorage.getItem("yomirra-history") ?? "{}").state?.items ?? {},
    stats: JSON.parse(localStorage.getItem("yomirra-stats") ?? "{}").state?.totalReadingTimeMs ?? 0,
    suggestions: Object.keys(localStorage).filter(key => key.startsWith("yomirra-save-suggestion")),
  }));
}

test("start private before opening, switch chapters and resume only the current one", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await withReader(page, baseURL, { mode: "paged", chapters: [2, 1] }, async main => {
    const toggle = page.getByRole("button", { name: "Mode samaran", exact: true });
    await page.goto("/bookmark");
    await expect(toggle).toBeEnabled({ timeout: 30_000 });
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await page.waitForLoadState("networkidle");
    await page.goto(main.path(1));
    await expect(toggle).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    const range = page.getByRole("slider", { name: "Pindah halaman" });
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 1 dari 4");
    await page.keyboard.press("ArrowLeft");
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 2 dari 4");
    await page.keyboard.press("m");
    await expect(page.getByText("Samaran", { exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.goto(main.path());
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
    expect(await readingState(page)).toEqual({ history: {}, stats: 0, suggestions: [] });
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => Object.values((await readingState(page)).history)).toEqual([
      expect.objectContaining({ chapterId: main.chapters[0].id, pageIndex: 2 }),
    ]);
  });
});

test("private scrolling and page hide preserve a public cursor across reload", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "vertical", pages: 12 }, async main => {
    await page.goto(main.path());
    const toggle = page.getByRole("button", { name: "Mode samaran", exact: true });
    await expect(page.locator(".reader-page-container[data-load-state=decoded]").first()).toBeVisible({ timeout: 30_000 });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const before = await readingState(page);
    expect(Object.keys(before.history)).toHaveLength(1);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator("[data-reader-end-controls]")).toBeInViewport();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await readingState(page)).toEqual(before);
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("yomirra-virtualizer-cache")))).toEqual([]);
  });
});
