import { setCompactViewport, expect, test } from "./fixtures";
import { openSearchMode, prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.beforeEach(async ({ page }) => prepareTitleSearch(page));

test("plot endpoint rejects empty clues before model or source lookup", async ({ request }) => {
  const response = await request.post("/api/search/plot-detective", { data: { query: " " } });
  expect(response.status()).toBe(400);
  expect((await response.json()).data).toEqual({ ok: false, fallback: true });
});

test("Lupa Judul runs only on submission and offers usable cards and honest availability", async ({ page }) => {
  const queries: string[] = [];
  await page.route("**/api/search/plot-detective**", async (route) => {
    queries.push(route.request().postDataJSON().query);
    await route.fulfill({ json: { data: { ok: true, candidates: [
      { title: searchFixtureHit.manga.title, aliases: ["Sekolah Bulan"], confidence: 0.83,
        reason: "Sekolah saat purnama.", hit: searchFixtureHit, partial: false },
      { title: "Moon City", aliases: [], confidence: 0.62, hit: null, partial: false },
      { title: "Night", aliases: [], confidence: 0.5, hit: null, partial: true },
    ] } } });
  });
  await setCompactViewport(page);
  await openSearchMode(page, "Lupa Judul");
  const submit = page.getByRole("button", { name: "Cari kemungkinan judul" });
  await expect(submit).toBeDisabled();
  const input = page.getByRole("textbox", { name: /Ingat bagian tertentu/ });
  await input.fill("sekolah saat purnama");
  expect(queries).toEqual([]);
  await input.press("Tab");
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  const list = page.getByRole("region", { name: "Tebakan judul" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("link").first()).toHaveAttribute("href", /\/manga\/[^/]+\/moon/);
  await expect(list).toContainText("Ceritanya belum bisa dipastikan");
  await expect(list).not.toContainText("83% cocok");
  await expect(list).toContainText("Sekolah Bulan");
  await expect(list).not.toContainText("Moon City");
  await expect(list).not.toContainText("Night");
  expect(queries).toEqual(["sekolah saat purnama"]);
  expect(page.url()).not.toContain("purnama");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await list.getByRole("button", { name: "Ubah petunjuk" }).press("Enter");
  await expect(input).toBeFocused();
  await input.fill("petunjuk lain");
  await expect(list).toHaveCount(0);
  expect(queries).toHaveLength(1);
});

test("plot fallback keeps the clues editable and offers keyboard return to ordinary search", async ({ page }) => {
  await page.route("**/api/search/plot-detective**", (route) =>
    route.fulfill({ json: { data: { ok: false, fallback: true } } }));
  await openSearchMode(page, "Lupa Judul");
  const input = page.getByRole("textbox", { name: /Ingat bagian tertentu/ });
  await input.fill("cerita waktu");
  await page.getByRole("button", { name: "Cari kemungkinan judul" }).press("Enter");
  await expect(page.getByRole("status")).toContainText("Coba lagi atau tambahkan nama tokoh dan kejadian yang khas.");
  await expect(page.getByRole("button", { name: "Coba lagi", exact: true })).toBeVisible();
  await expect(input).toHaveValue("cerita waktu");
  await page.getByRole("button", { name: "Cari judul langsung" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Cari komik" })).toHaveValue("judul");
});
