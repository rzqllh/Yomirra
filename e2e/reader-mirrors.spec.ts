import { setCompactViewport, test, expect } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

for (const mirrors of [[13, 12.5, 12], [13, 12]]) {
  test(`reader routes to detail without guessing a chapter from ${mirrors.join(", ")}`, async ({ page, baseURL }) => {
    await setCompactViewport(page);
    await withReader(page, baseURL, { mode: mirrors.length === 3 ? "paged" : "vertical", mirrors, stubRelated: true }, async (main, mirror) => {
      let lookups = 0;
      await page.route("**/api/sources/kiryuu/manga/*/chapters*", route => {
        lookups++;
        return route.fulfill({json:{data:[]}});
      });
      await page.route("**/api/sources/search?**", route => route.fulfill({json:{data:{resultsBySource:{}}}}));
      await page.route("**/api/library/mappings", route => route.fulfill({json:{data:[
        {sourceId: main.sourceId, mangaId:main.id, canonicalId:"fixture"},
        {sourceId: mirror.sourceId, mangaId:mirror.id, canonicalId:"fixture"},
      ]}}));
      await page.goto(main.path());
      const trigger = page.getByRole("button", {name:"Lihat sumber di detail komik"});
      await expect(trigger).toBeVisible({timeout:30000});
      await trigger.press("Enter");
      await expect(page).toHaveURL(url => url.pathname === main.path().split("/read/")[0], {timeout:30000});
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const source = page.getByRole("button", {name:/Pilih sumber/}).first();
      await source.press("Enter");
      const dialog = page.getByRole("dialog", {name:"Pilih sumber"});
      await expect(dialog.getByRole("link", {name:/Kiryuu/})).toHaveAttribute("href", new RegExp("/manga/kiryuu/" + mirror.id + "(?:$|[?])"));
      await page.keyboard.press("Escape");
      await expect(source).toBeFocused();
      expect(lookups).toBe(0);
    });
  });
}

test("failed images offer recovery through detail without launching a picker", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "paged", stubRelated: true }, async main => {
    await page.route("**/api/proxy/image?**", route => route.fulfill({ status: 404 }));
    await page.route("https://example.test/**", route => route.fulfill({ status: 404 }));
    await page.goto(main.path());
    const recovery = page.getByRole("button", { name: "Baca dari sumber lain" }).first();
    await expect(recovery).toBeVisible({ timeout: 55_000 });
    await recovery.press("Enter");
    await expect(page).toHaveURL(url => url.pathname === main.path().split("/read/")[0]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test("the reader error boundary offers a retry after invalid chapter content", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { malformedTitle: true }, async main => {
    await page.goto(main.path());
    await expect(page.getByText("Chapter belum bisa dibuka", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
  });
});
