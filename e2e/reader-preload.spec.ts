import { test, expect } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("manga defaults to RTL and advances a bounded preload window", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { chapters: [2, 1], pages: 10 }, async main => {
    const next = main.chapters[0].id;
    const requests: string[] = [];
    await page.route("**/chapters/" + next + "/pages**", route => {
      requests.push(route.request().url());
      return route.fulfill({ status: 503 });
    });
    await page.goto(main.path(1));
    const range = page.getByRole("slider", { name: "Pindah halaman" });
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 1 dari 10", { timeout: 30_000 });
    await expect(page.getByTestId("paged-preload-container").locator("img")).toHaveCount(3);
    for (let n = 2; n <= 7; n++) {
      await page.keyboard.press("ArrowLeft");
      await expect(range).toHaveAttribute("aria-valuetext", "Halaman " + n + " dari 10");
    }
    expect(requests).toHaveLength(0);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => requests.length).toBe(1);
    await page.keyboard.press("ArrowLeft");
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 9 dari 10");
    await expect(page.getByTestId("paged-preload-container").locator("img")).toHaveCount(1);
    await expect(page.locator(".reader-page-container")).toHaveAttribute("data-load-state", "decoded");
    expect(requests).toHaveLength(1);
    await expect(page).toHaveURL(url => url.pathname === main.path(1));
  });
});

test("long strips request only the next manifest on approaching the end", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { format: "manhua", chapters: [4, 3], pages: 18 }, async main => {
    const next = main.chapters[0].id;
    const requests: string[] = [];
    await page.route("**/chapters/" + next + "/pages**", route => {
      requests.push(route.request().url());
      return route.fulfill({ json: { data: { chapterId: next, pages: [{ index: 1, url: "https://example.test/next.png" }] } } });
    });
    page.on("request", req => { if (req.url().includes("next.png")) requests.push(req.url()); });
    await page.goto(main.path(1));
    await expect(page.getByRole("slider", { name: "Posisi baca" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".reader-page-container[data-load-state=decoded]").first()).toBeVisible();
    expect(requests).toHaveLength(0);
    await page.evaluate(() => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * 0.85));
    await expect.poll(() => requests.length).toBe(1);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator("[data-reader-end-controls]")).toBeInViewport();
    expect(requests).toHaveLength(1);
  });
});

test("manual mode overrides automatic selection after reload", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { format: "manhwa", pages: 10 }, async main => {
    await page.goto(main.path());
    await expect(page.locator('[data-reader-tap-owner="vertical"]')).toBeVisible({ timeout: 25_000 });
    const settings = page.getByRole("button", { name: "Pengaturan pembaca" });
    // The desktop side panel is open by default. Mobile uses a collapsed drawer.
    const desktop = page.viewportSize()!.width >= 768;
    await expect(settings).toHaveAttribute("aria-expanded", String(desktop));
    if (!desktop) await settings.press("Enter");
    await expect(settings).toHaveAttribute("aria-expanded", "true");
    const mode = page.getByRole("group", { name: "Mode baca" });
    await expect(mode.getByRole("button", { name: "Otomatis" })).toHaveAttribute("aria-pressed", "true");
    await mode.getByRole("button", { name: "Per halaman" }).press("Enter");
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-reader-tap-owner="paged"]')).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.reload();
    await expect(page.getByRole("slider", { name: "Pindah halaman" })).toBeVisible({ timeout: 20_000 });
  });
});
