import { setCompactViewport, expect, test, type Page } from "./fixtures";
import { openSearchMode, prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.describe.configure({ timeout: 120_000 });

const { sourceId, manga } = searchFixtureHit;
const blocked = { ...manga, genres: ["Harem"] };
const hit = { sourceId, manga: { ...manga, vibeTags: ["harem"] } };
const settings = "/settings#tema-dihindari";
const explore = "/library?source=" + sourceId;
const search = "/search?q=judul";

// Compile both destinations before opening Settings. Next dev can otherwise
// reload the current WebKit document while navigating to a cold route.
test.beforeAll(async ({ request }) => {
  for (const path of [explore, search]) {
    const response = await request.get(path);
    expect(response.ok()).toBe(true);
    await response.dispose();
  }
});

test.beforeEach(async ({ page }) => {
  await prepareTitleSearch(page);
  await page.route("**/api/sources/*/popular**", (route) => route.fulfill({ json: {
    data: { mangas: [blocked, { ...manga, id: "visible", title: "Bulan Terang", genres: ["non-harem"] }], hasNextPage: false },
  } }));
  await page.route("**/api/sources/*/search**", (route) => route.fulfill({ json: {
    data: { sourceId, results: [blocked], hasNextPage: false },
  } }));
});

async function configure(page: Page) {
  await page.goto(settings);
  const input = page.getByRole("textbox", { name: "Tema yang dihindari" });
  await expect(input).toBeEditable({ timeout: 20_000 });
  await input.fill(" HAREM ");
  await input.press("Enter");
  const remove = page.getByRole("button", { name: "Hapus tema harem" });
  await expect(remove).toBeVisible();
  await expect(input).toBeFocused();
  await input.fill("harem");
  await expect(page.getByText("Tema ini sudah ditambahkan.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tambah", exact: true })).toBeDisabled();
  await input.clear();
}

test("hide survives reload in Explore and Search without triggering automatic rescue", async ({ page }) => {
  await setCompactViewport(page, 740);
  const ai: string[] = [];
  page.on("request", (request) => {
    if (/generativelanguage|\/api\/(ai|search\/(resolve-alias|vibe|plot-detective))/.test(request.url())) ai.push(request.url());
  });
  await configure(page);
  await page.reload();
  await expect(page.getByRole("button", { name: "Hapus tema harem" })).toBeVisible({ timeout: 20_000 });
  for (const path of [explore, search]) {
    await page.goto(path);
    await expect(page.getByText("1 komik disembunyikan.", { exact: false })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(manga.title, { exact: true })).toHaveCount(0);
    if (path === explore) await expect(page.getByRole("link", { name: "Lihat Bulan Terang" })).toBeVisible();
  }
  await page.getByRole("link", { name: "Atur tema" }).press("Enter");
  await expect(page).toHaveURL(/settings#tema-dihindari/);
  await expect(page.locator("#tema-dihindari")).toBeFocused();
  const remove = page.getByRole("button", { name: "Hapus tema harem" });
  await expect(remove).toBeEnabled();
  await expect(remove).toBeInViewport();
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Tema yang dihindari" })).toBeFocused();
  await page.goto(search);
  await expect(page.getByRole("link", { name: "Lihat " + manga.title })).toBeVisible({ timeout: 20_000 });
  expect(ai).toEqual([]);
});

test("blur persists but keyboard reveals are temporary and block card interaction until revealed", async ({ page }) => {
  await configure(page);
  await page.getByRole("button", { name: "Buramkan", exact: true }).press("Space");
  await page.reload();
  await expect(page.getByRole("button", { name: "Buramkan", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  for (const path of [search, explore]) {
    await page.goto(path);
    const toggle = page.getByRole("button", { name: "Tampilkan", exact: true });
    const card = page.getByRole("link", { name: "Lihat " + manga.title });
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveCount(0);
    await expect(page.locator("[inert]").filter({ hasText: manga.title }).last()).toHaveCSS("filter", /blur/);
    await toggle.press("Enter");
    await expect(card).toBeVisible();
    await page.getByRole("button", { name: "Buramkan lagi" }).press("Space");
    await expect(card).toHaveCount(0);
    await toggle.press("Enter");
    await page.reload();
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveCount(0);
  }
});

test("the same preference applies to aliases, Vibe and plot clues", async ({ page }) => {
  await configure(page);
  for (const endpoint of ["vibe", "resolve-alias", "plot-detective"]) {
    await page.route("**/api/search/" + endpoint + "**", (r) => r.fulfill({ json: { data: {
      ok: true, items: [hit], candidates: [{ title: manga.title, aliases: ["Bulan"], hit, confidence: 0.8 }],
    } } }));
  }
  await page.goto(search);
  await page.getByRole("button", { name: "Cari judul alternatif" }).press("Enter");
  await expect(page.getByRole("region", { name: "Hasil judul alternatif" })).toContainText("disembunyikan");
  await openSearchMode(page, "Vibe");
  await page.getByRole("textbox", { name: /Komik seperti apa/ }).press("Enter");
  await expect(page.getByRole("region", { name: "Hasil pencarian vibe" })).toContainText("disembunyikan");
  await openSearchMode(page, "Lupa Judul");
  await page.getByRole("textbox", { name: /Ingat bagian tertentu/ }).fill("sekolah bulan");
  await page.getByRole("button", { name: "Cari kemungkinan judul" }).press("Enter");
  const guesses = page.getByRole("region", { name: "Tebakan judul" });
  await expect(guesses).toContainText("disembunyikan");
  await expect(guesses).not.toContainText("Bulan");
});

test("settings boundary retains retry and home actions on a corrupt language preference", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("yomirra-settings",
    JSON.stringify({ version: 7, state: { preferredLanguages: null } })));
  await page.goto(settings);
  const alert = page.getByRole("alert").filter({ hasText: "Pengaturan belum bisa dimuat" });
  await expect(alert.getByRole("button", { name: "Coba lagi" })).toBeEnabled({ timeout: 20_000 });
  await expect(alert.getByRole("link", { name: "Ke Beranda" })).toHaveAttribute("href", "/");
});
