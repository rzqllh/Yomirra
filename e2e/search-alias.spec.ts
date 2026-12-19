import { expect, test } from "./fixtures";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.beforeEach(async ({ page }) => prepareTitleSearch(page));

test("alternate title route refuses ordinary title requests", async ({ request }) => {
  const response = await request.post("/api/search/resolve-alias", { data: { query: "Tensura" } });
  expect(response.status()).toBe(400);
});

test("ordinary matches cost zero alias calls until the explicit keyboard action", async ({ page }) => {
  const triggers: string[] = [];
  await page.route("**/api/search/resolve-alias**", async (route) => {
    triggers.push(route.request().postDataJSON().trigger);
    await route.fulfill({ json: { data: { ok: true, resolvedTitles: ["Other"], items: [searchFixtureHit], partial: true } } });
  });
  await page.goto("/search?q=judul");
  const action = page.getByRole("button", { name: "Cari lintas judul alternatif" });
  await expect(action).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText("Hasil judul biasa", { exact: true }).first()).toBeVisible();
  expect(triggers).toEqual([]);
  await action.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Hasil judul alternatif" })).toContainText(searchFixtureHit.manga.title);
  await expect(page.getByText("Sebagian sumber belum merespons.")).toBeVisible();
  expect(triggers).toEqual(["explicit"]);
});

test("only settled zero results trigger automatic rescue with actionable fallback", async ({ page }) => {
  const events: string[] = [];
  await page.route("**/api/sources/*/search**", async (route) => {
    events.push("source");
    await route.fulfill({ json: { data: { sourceId: searchFixtureHit.sourceId, results: [], hasNextPage: false } } });
  });
  await page.route("**/api/search/intelligence**", async (route) => {
    events.push("local");
    await route.fulfill({ json: { data: { scores: {}, catalogMatches: [], semanticAvailable: false } } });
  });
  await page.route("**/api/search/resolve-alias**", async (route) => {
    events.push(route.request().postDataJSON().trigger);
    await route.fulfill({ json: { data: { ok: false, fallback: true } } });
  });
  await page.goto("/search?q=Tensura");
  const action = page.getByRole("button", { name: "Ubah kata kunci" });
  await expect(action).toBeVisible({ timeout: 20_000 });
  expect(events).toEqual(["source", "local", "empty"]);
  await action.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Cari komik" })).toBeFocused();
});
