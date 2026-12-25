import { setCompactViewport, test, expect } from "./fixtures";
import { warmMirror, withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

test("toolbar switches directly to the decimal chapter by keyboard", async ({ page, baseURL }) => {
  await setCompactViewport(page);
  await withReader(page, baseURL, { mode: "paged", mirrors: [13, 12.5, 12] }, async (main, mirror) => {
    await warmMirror(page, mirror.id);
    let lookups = 0;
    await page.route("**/api/sources/kiryuu/manga/*/chapters*", route => {
      lookups++;
      return route.continue();
    });
    await page.goto(main.path());
    const trigger = page.getByRole("button", { name: "Pindah sumber" });
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Pindah sumber" });
    const kiryuu = dialog.getByRole("button", { name: /Kiryuu/ });
    await expect(kiryuu).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.press("Space");
    expect(lookups).toBe(0);
    await kiryuu.press("Enter");
    await expect(page).toHaveURL(url => url.pathname === mirror.path(1), { timeout: 35_000 });
    await expect(page.locator("header").getByText("Chapter 12.5", { exact: true })).toBeVisible();
    expect(lookups).toBe(1);
  });
});

test("retry a failed lookup and warn before the nearest earlier chapter", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "vertical", mirrors: [13, 12] }, async (main, mirror) => {
    await warmMirror(page, mirror.id);
    await page.route("**/api/sources/kiryuu/manga/*/chapters*", route => route.fulfill({ json: { data: [] } }), { times: 1 });
    await page.goto(main.path());
    await page.getByRole("button", { name: "Pindah sumber" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Pindah sumber" });
    const kiryuu = dialog.getByRole("button", { name: /Kiryuu/ });
    await kiryuu.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("belum tersedia");
    await expect(page).toHaveURL(url => url.pathname === main.path());
    await kiryuu.press("Enter");
    await expect(page.getByText("Chapter 12.5 tidak tersedia. Membuka chapter 12.")).toBeVisible({ timeout: 25_000 });
    await expect(page).toHaveURL(url => url.pathname === mirror.path(1), { timeout: 25_000 });
  });
});

test("failed images open the same selector and dismissal cancels switching", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged" }, async main => {
    await page.route("**/api/proxy/image?**", route => route.fulfill({ status: 404 }));
    await page.route("https://example.test/**", route => route.fulfill({ status: 404 }));
    await page.goto(main.path());
    const recovery = page.getByRole("button", { name: "Baca dari sumber lain" }).first();
    await expect(recovery).toBeVisible({ timeout: 55_000 });
    await recovery.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Pindah sumber" });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/sources/kiryuu/manga/*/chapters*", async route => { await pending; await route.continue(); });
    const choice = dialog.getByRole("button", { name: /Kiryuu/ });
    await choice.press("Enter");
    await expect(choice).toBeDisabled();
    await page.keyboard.press("Escape");
    release();
    await expect(dialog).toHaveCount(0);
    await expect(recovery).toBeFocused();
    await expect(page).toHaveURL(url => url.pathname === main.path());
  });
});

test("the reader error boundary offers a retry after invalid chapter content", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { malformedTitle: true }, async main => {
    await page.goto(main.path());
    await expect(page.getByText("Chapter belum bisa dibuka", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
  });
});
