import { expect, test } from "./fixtures";
import { openHomeWithFeed } from "./home-feed";

test.use({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });

const title = "Perjalanan Sang Penjaga Hutan Menuju Kota di Balik Awan";

test.beforeEach(async ({ page, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname),
    "These reading fixtures run only on loopback");
  await page.route(url => url.origin !== new URL(baseURL!).origin, route => route.abort());
  await page.route("**/api/sources/nsfw-ids", route => route.fulfill({ json: { data: [] } }));
  await page.addInitScript(({ title }) => {
    const timestamp = "2026-11-23T12:00:00.000Z";
    const refs = ["komiku", "shinigami"].map((sourceId, index) => ({
      id: "saved-" + index, sourceId, mangaId: "work-" + index, title, isBookmarked: true,
      status: "ONGOING", isNsfw: false, addedAt: timestamp, updatedAt: timestamp,
    }));
    const save = (key: string, version: number, state: object) =>
      localStorage.setItem(key, JSON.stringify({ state, version }));
    localStorage.setItem("theme", "light");
    save("yomirra-onboarding", 0, { hasCompletedOnboarding: true });
    save("yomirra-settings", 4, { checkOnAppStart: false, hideNsfw: true });
    save("yomirra-source-preferences", 2, { disabledSources: [], hiddenFromHomeSources: [] });
    save("yomirra-library", 1, { items: Object.fromEntries(refs.map(item => [item.id, item])) });
    save("yomirra-history", 2, { items: Object.fromEntries(refs.map((item, index) => [item.id, {
      sourceId: item.sourceId, mangaId: item.mangaId, mangaTitle: title, savedTitleId: item.id,
      chapterId: "current-" + index, chapterTitle: "Chapter 49", readAt: Date.now() - index,
      pageIndex: 9, totalPages: 14, isNsfw: false,
    }])) });
    save("yomirra-updates", 2, { items: Object.fromEntries(Array.from({ length: 5 }, (_, index) =>
      ["work-" + index, {
        sourceId: index === 1 ? "shinigami" : "komiku", mangaId: "work-" + index, mangaTitle: "Komik " + index,
        latestChapterId: "chapter-" + index, latestChapterTitle: "Chapter 50", detectedAt: new Date().toISOString(),
      }]
    )) });
  }, { title });
});

test("Library compares an identical title once and keeps both sources selectable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 706 });
  await page.goto("/bookmark");
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  await page.getByText("Kelola judul yang mirip", { exact: true }).click();
  const review = page.getByRole("region", { name: "Saran penggabungan judul duplikat" });
  await expect(review.getByText(title, { exact: true })).toHaveCount(1);
  const compare = review.getByRole("button", { name: "Tinjau" });
  const reject = review.getByRole("button", { name: "Bukan seri yang sama" });
  expect((await compare.boundingBox())!.y).toBeCloseTo((await reject.boundingBox())!.y);
  await expect(page.locator('[data-manga-card="progress"]').first()).toContainText("64% chapter");
  await page.screenshot({ path: test.info().outputPath("library.png"), scale: "css" });
  await compare.click();
  const dialog = page.getByRole("dialog", { name: "Gabungkan judul?" });
  const sources = dialog.getByRole("radio");
  await expect(sources).toHaveCount(2);
  await expect(dialog.getByText(title, { exact: true })).toHaveCount(1);
  await sources.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(sources.last()).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Gabungkan", exact: true })).toBeInViewport();
  await expect(dialog).toHaveCSS("opacity", "1");
  const inset = await sources.last().evaluate(el => {
    const label = el.closest("label")!.getBoundingClientRect();
    const scroller = el.closest(".work-identity-sheet")!.getBoundingClientRect();
    return Math.min(label.left - scroller.left, scroller.right - label.right);
  });
  expect(inset).toBeGreaterThanOrEqual(2);
  expect(await dialog.getByRole("button", { name: "Gabungkan", exact: true }).evaluate(el => {
    const box = el.getBoundingClientRect();
    const scroller = el.closest(".work-identity-sheet")!.getBoundingClientRect();
    return Math.min(scroller.right - box.right, scroller.bottom - box.bottom);
  })).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: test.info().outputPath("review.png"), scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: "Batal" }).click();
  await expect(review).toBeVisible();
  await expect(compare).toBeFocused();
  await review.getByRole("button", { name: "Lewati" }).click();
  await expect(review).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("Weekly schedule keeps the full accessible title, real chapter and both actions on narrow cards", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 706 });
  await page.goto("/updates");
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  const days = page.getByRole("group", { name: "Hari rilis" });
  await expect(days).toBeInViewport({ ratio: 1 });
  await expect(days.getByRole("button", { pressed: true })).toBeInViewport({ ratio: 1 });
  expect(await days.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await days.getByRole("button", { name: /^Semua\b/ }).click();
  await expect(days.getByRole("button", { name: /^Semua\b/ })).toHaveAttribute("aria-pressed", "true");
  await expect(days).toBeInViewport({ ratio: 1 });
  const card = page.getByRole("article").filter({ hasText: title }).first();
  const heading = card.getByRole("heading", { name: title, exact: true });
  const select = card.getByRole("button", { name: /^Jadwal rilis untuk/ });
  const read = card.getByRole("link", { name: `Lanjut ${title}`, exact: true });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute("title", title);
  await expect(card).toHaveAttribute("data-manga-card", "schedule");
  await expect(card).toContainText("Chapter 49");
  await expect(card).not.toContainText("Ch. 1");
  await expect(read).toHaveAttribute("href", /\/read\/current-\d/);
  await page.screenshot({ path: test.info().outputPath("weekly.png"), scale: "css", animations: "disabled" });
  for (const width of [320, 390, 640, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await heading.evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 &&
      el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1
    )).toBe(true);
    // Measure the action and its own card in one frame while the desktop rail resizes.
    for (const control of [select, read]) {
      const metrics = await control.evaluate(el => {
        const frame = el.closest("article")!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return { height: box.height, left: box.left - frame.left, right: frame.right - box.right };
      });
      expect(metrics.height).toBeGreaterThanOrEqual(44);
      expect(metrics.left).toBeGreaterThanOrEqual(0);
      expect(metrics.right).toBeGreaterThanOrEqual(-1);
    }
    expect(await select.evaluate(el => el.getBoundingClientRect().width >= 44)).toBe(true);
    expect(await read.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await select.click();
  await expect(page.getByRole("menuitemradio", { name: /^Otomatis ·/ })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Home keeps the active reading shelf, bell count and compact dock clear", async ({ page, baseURL }) => {
  await openHomeWithFeed(page, baseURL);
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  await expect(page.locator("header:visible .thought-stamp")).toBeInViewport();
  await expect(page.locator("#continue-reading-title")).toHaveText("Lanjut Baca");
  await expect(page.locator("#continue-reading-title")).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("home.png"), scale: "css" });
  await page.locator("header:visible").getByRole("button", { name: /^Pembaruan/ }).click();
  const count = page.getByText("5 terbaru", { exact: true });
  await expect(count).toBeVisible();
  expect(await count.evaluate(label => {
    const range = document.createRange();
    range.selectNodeContents(label);
    return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
  })).toBe(1);
  await page.screenshot({ path: test.info().outputPath("updates.png"), scale: "css" });
  await page.keyboard.press("Escape");
  const dock = page.getByRole("navigation", { name: "Navigasi utama" });
  const header = page.locator("main header:visible").first();
  await expect(header).toHaveCSS("background-color", /^rgb\(/);
  // A settled screenshot misses a pill that briefly sweeps over the next icon.
  const overlap = await dock.evaluate(nav => new Promise<number>(resolve => {
    const pill = nav.querySelector(".yomirra-dock-indicator")!;
    const nextIcon = nav.querySelector(".dock-current + a svg")!;
    let worst = 0;
    document.body.style.minHeight = "2200px";
    const deadline = performance.now() + 5000;
    const measure = () => {
      const rect = pill.getBoundingClientRect();
      worst = Math.max(worst, rect.right - nextIcon.getBoundingClientRect().left);
      if (nav.dataset.compact === "true" && rect.width <= 44.5 && nav.querySelector(".dock-current")!.getBoundingClientRect().width <= 44.5) {
        resolve(worst);
      } else if (performance.now() > deadline) resolve(Infinity);
      else requestAnimationFrame(measure);
    };
    requestAnimationFrame(measure);
    window.scrollTo({ top: 440, behavior: "instant" });
  }));
  expect(overlap).toBe(0);
  await expect(dock).toHaveAttribute("data-compact", "true");
  await expect.poll(() => dock.evaluate(el => el.getBoundingClientRect().bottom)).toBe(844);
  await expect(header.getByRole("button", { name: "Cari komik" })).toBeVisible();
  await expect(header.locator(".thought-stamp")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("home-scrolled.png"), scale: "css", animations: "disabled" });
});

test("Hidden sources stay out of the schedule and bell and remain unread", async ({ page }) => {
  await page.route("**/api/sources/nsfw-ids", route => route.fulfill({ json: { data: ["komiku"] } }));
  await page.goto("/updates");
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  const days = page.getByRole("group", { name: "Hari rilis" });
  await days.getByRole("button", { name: "Semua 1", exact: true }).click();
  await expect(page.locator('[data-manga-card="schedule"]')).toHaveCount(1);
  await expect(page.locator('[data-manga-card="schedule"]')).toContainText("Shinigami");
  await page.locator("header:visible").getByRole("button", { name: "Pembaruan, 1 belum dibaca" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("1 terbaru")).toBeVisible();
  await expect(menu.getByText("Komik 1")).toBeVisible();
  await expect(menu.getByText("Komik 0")).toHaveCount(0);
  const items = await page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-updates")!).state.items);
  expect(items["work-1"].seenAt).toBeTruthy();
  expect(items["work-0"].seenAt).toBeUndefined();
});
