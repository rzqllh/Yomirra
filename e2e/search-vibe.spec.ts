import { setCompactViewport, test, expect } from "./fixtures";
import { openSearchMode, prepareTitleSearch, searchFixtureHit } from "./search-fixture";
import { cardMetadataFixture, expectListCardGeometry } from "./card-layout-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.beforeEach(async ({ page }) => prepareTitleSearch(page));

test("vibe endpoint rejects missing queries before any provider call", async ({ request }) => {
  const response = await request.post("/api/search/vibe", { data: { query: "" } });
  expect(response.status()).toBe(400);
  expect((await response.json()).data.fallback).toBe(true);
});

test("only explicit keyboard submission searches by vibe and renders a readable card", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("yomirra-settings", JSON.stringify({ state: { listingViewMode: "compact" }, version: 7 })));
  const queries: string[] = [];
  const detailRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/manga/moon")) detailRequests.push(request.url());
  });
  await page.route("**/api/search/vibe**", async (route) => {
    queries.push(route.request().postDataJSON().query);
    await route.fulfill({ json: { data: { ok: true, items: [{ ...searchFixtureHit, manga: { ...searchFixtureHit.manga, ...cardMetadataFixture } }] } } });
  });
  await setCompactViewport(page);
  await openSearchMode(page, "Vibe");
  const input = page.getByRole("textbox", { name: /Komik seperti apa/ });
  await input.fill("");
  await expect(page.getByRole("button", { name: "Temukan komik" })).toBeDisabled();
  await input.fill("fantasi gelap tanpa romansa");
  expect(queries).toEqual([]);
  await input.press("Enter");
  await expect(page.getByText(searchFixtureHit.manga.title, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Sampul tidak tersedia").first()).toBeInViewport();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: searchFixtureHit.manga.title, exact: true }) });
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectListCardGeometry(card, true);
    await card.screenshot({ path: test.info().outputPath(`search-list-${width}.png`), animations: "disabled" });
  }
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(detailRequests).toEqual([]);
  expect(queries).toEqual(["fantasi gelap tanpa romansa"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("unavailable vibe keeps intent and allows explicit retry", async ({ page }) => {
  await page.route("**/api/search/vibe**", (route) => route.fulfill({ status: 429, body: "rate limit" }));
  await openSearchMode(page, "Vibe");
  const input = page.getByRole("textbox", { name: /Komik seperti apa/ });
  await input.fill("langit senja");
  await input.press("Enter");
  await expect(page.getByText("Belum bisa mencocokkan preferensimu", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("langit senja");
  await expect(page.getByRole("button", { name: "Vibe", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
});

test("empty vibe results have a keyboard path back to keyword search", async ({ page }) => {
  await page.route("**/api/search/vibe**", (route) => route.fulfill({ json: { data: { ok: true, items: [] } } }));
  await openSearchMode(page, "Vibe");
  await page.getByRole("textbox", { name: /Komik seperti apa/ }).press("Enter");
  const action = page.getByRole("button", { name: "Cari dengan kata kunci" });
  await action.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Cari komik" })).toHaveValue("judul");
});

test("search route boundary offers retry and navigation after a render failure", async ({ page }) => {
  await page.route("**/api/search/vibe**", (route) => route.fulfill({
    json: { data: { ok: true, items: [{ ...searchFixtureHit, manga: { ...searchFixtureHit.manga, title: { broken: true } } }] } },
  }));
  await openSearchMode(page, "Vibe");
  await page.getByRole("textbox", { name: /Komik seperti apa/ }).press("Enter");
  const boundary = page.getByRole("alert").filter({ hasText: "Pencarian belum bisa dimuat" });
  await expect(boundary).toBeVisible();
  await expect(boundary.getByRole("link", { name: "Jelajahi komik" })).toHaveAttribute("href", "/library");
  await expect(boundary.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
});
