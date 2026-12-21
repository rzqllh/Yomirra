import { test, expect, type Page } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

const missing = "Chapter 45 tidak ada di sumber ini.";
const rescue = "Ch. 45 tersedia di Kiryuu";

// Compile the local Next route before the browser's eight-second lookup deadline.
async function warmMirror(page: Page, mangaId: string) {
  const path = "/api/sources/kiryuu/manga/" + mangaId + "/chapters";
  const response = await page.request.get(path, { timeout: 60_000 });
  expect(response.ok()).toBe(true);
  expect((await response.json()).data[0].mangaId).toBe(mangaId);
  await response.dispose();
  return path;
}

test("the chapter list and vertical end card offer the same exact keyboard rescue", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await withReader(page, baseURL, { mode: "vertical", chapters: [46, 44, 43], mirrors: [46, 45, 44], stubRelated: true },
    async (main, mirror) => {
      const detail = "/manga/" + main.sourceId + "/" + main.id;
      const response = await page.request.get(detail);
      expect(response.ok()).toBe(true);
      await response.dispose();
      await warmMirror(page, mirror.id);
      await page.goto(detail + "?returnTo=%2Fbookmark");
      const list = page.getByRole("region", { name: /Daftar chapter/ });
      await expect(list.getByText(missing)).toBeVisible({ timeout: 30_000 });
      const link = list.getByRole("link", { name: rescue });
      await expect(link).toHaveAttribute("href", mirror.path(1) + "?returnTo=%2Fbookmark", { timeout: 25_000 });
      await page.getByRole("button", { name: "Terbaru", exact: true }).press("Enter");
      await expect(page.getByRole("button", { name: "Terlama", exact: true })).toBeVisible();
      await expect(link).toBeVisible();
      await list.getByRole("link", { name: /baca Chapter 44/i }).press("Enter");
      await expect(page).toHaveURL(url => url.pathname === main.path(1), { timeout: 30_000 });
      const end = page.locator("[data-reader-end-controls]");
      await expect(end.getByRole("link", { name: rescue })).toBeVisible({ timeout: 25_000 });
      await end.scrollIntoViewIfNeeded();
      const next = end.getByRole("button", { name: "Selanjutnya" });
      await expect(next).toBeInViewport();
      await expect(next).toHaveAccessibleDescription(/Chapter 45 tidak ada di sumber ini/);
      await expect(next).toBeEnabled();
      expect(await end.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await end.getByRole("link", { name: rescue }).press("Enter");
      await expect(page).toHaveURL(url => url.pathname === mirror.path(1) &&
        url.searchParams.get("returnTo") === "/bookmark", { timeout: 30_000 });
      await expect(page.locator("header").getByText("Chapter 45", { exact: true })).toBeVisible();
    });
});

test("paged Next warns again at the end and stays usable without an exact mirror", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged", chapters: [46, 44], mirrors: [45.5, 44], pages: 3 }, async (main, mirror) => {
    const mirrorPath = await warmMirror(page, mirror.id);
    await page.route("**/api/sources/kiryuu/manga/*/chapters*", route => route.fulfill({ status: 503 }), { times: 1 });
    await page.goto(main.path(1));
    const dock = page.getByRole("group", { name: "Kontrol pembaca" });
    await expect(dock.getByText(missing)).toBeVisible({ timeout: 30_000 });
    const retry = dock.getByRole("button", { name: "Cek ulang sumber lain" });
    await expect(retry).toBeEnabled({ timeout: 25_000 });
    const retried = page.waitForResponse(response => new URL(response.url()).pathname === mirrorPath);
    await retry.press("Enter");
    expect((await retried).status()).toBe(200);
    await expect(dock.getByRole("button", { name: /Cek ulang sumber lain|Memeriksa sumber lain/ })).toHaveCount(0);
    await expect(dock.getByRole("link", { name: /tersedia di/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Daftar chapter" }).press("Enter");
    const drawer = page.getByRole("dialog", { name: "Daftar chapter" });
    await expect(drawer.getByRole("button", { name: /Chapter 44, Ch. 45 hilang/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await page.keyboard.press("ArrowLeft");
    const range = page.getByRole("slider", { name: "Pindah halaman" });
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 2 dari 3");
    await page.keyboard.press("m");
    await expect(dock).toBeHidden();
    await page.keyboard.press("ArrowLeft");
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 3 dari 3");
    const next = dock.getByRole("button", { name: "Chapter berikutnya" });
    await expect(next).toHaveAccessibleDescription(missing);
    await next.press("Enter");
    await expect(page).toHaveURL(url => url.pathname === main.path(), { timeout: 25_000 });
    await expect(dock.getByText(missing)).toHaveCount(0);
  });
});

test("duplicate releases remain readable without mirror lookups", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged", chapters: [46, 45, 45, 44], chapterTitles: ["Chapter 46", "45 Fixed", "45.0"] },
    async main => {
      let requests = 0;
      page.on("request", request => {
        if (/\/api\/sources\/kiryuu\/manga\/[^/]+\/chapters/.test(request.url())) requests++;
      });
      await page.goto(main.path(2));
      const next = page.getByRole("button", { name: "Chapter berikutnya" });
      await expect(next).toHaveAccessibleDescription("Nomor chapter 45 muncul lebih dari sekali.", { timeout: 30_000 });
      await next.press("Enter");
      await expect(page).toHaveURL(url => url.pathname === main.path(1), { timeout: 25_000 });
      expect(requests).toBe(0);
    });
});
