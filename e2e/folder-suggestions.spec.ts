import { setCompactViewport, expect, test, type Page } from "./fixtures";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", actionTimeout: 15_000 });
test.describe.configure({ timeout: 120_000 });
const bookmark = "/bookmark?tab=collection";
const endpoint = "/api/ai/folder-suggest";

test.beforeAll(async ({ request }) => {
  for (const path of [bookmark, "/search?q=judul"]) await request.get(path, { timeout: 100_000 });
});

async function seed(page: Page, corrupt = false) {
  await prepareTitleSearch(page);
  await page.route("**/manga/m-*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    return route.fulfill({ json: { data: {
      id, title: id === "m-0" ? "Bulan" : "Bintang", coverUrl: "/cover.png", description: "Kisah pendekar",
    } } });
  });
  await page.addInitScript((broken) => {
    if (sessionStorage.getItem("folder-seed")) return;
    sessionStorage.setItem("folder-seed", "1");
    const items = Object.fromEntries(["Bulan", "Bintang"].map((title, i) => ["private-" + i, {
      id: "private-" + i, sourceId: "shinigami", mangaId: "m-" + i, title: broken ? { title } : title,
      addedAt: "2026-01-01", updatedAt: "2026-01-02", coverUrl: "/cover.png", vibeTags: ["Murim"], userRating: 9,
    }]));
    localStorage.setItem("yomirra-library", JSON.stringify({ version: 1, state: { items } }));
  }, corrupt);
}

async function create(page: Page) {
  await page.goto(bookmark);
  const options = page.getByRole("button", { name: "Opsi lainnya" });
  await expect(options).toBeVisible({ timeout: 30_000 });
  await options.press("Enter");
  await page.getByRole("menuitem", { name: "Buat koleksi" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Koleksi Baru" });
  await dialog.getByLabel("Nama Koleksi").fill("Murim");
  await Promise.all([
    page.waitForResponse("**" + endpoint),
    dialog.getByRole("button", { name: "Buat", exact: true }).press("Enter"),
  ]);
  await expect(dialog).toHaveCount(0);
  return options;
}

function stored(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-collections")!).state);
}

const matches = { ok: true, folderSeedTags: ["murim"], suggestions: [
  { id: "item-1", rationale: "Dunia bela diri" }, { id: "item-2", rationale: "Petualangan pendekar" },
] };

test("API validates request bodies before using the gateway", async ({ request }) => {
  expect((await request.post(endpoint, { data: { folderName: "Murim", items: [] } })).status()).toBe(400);
  expect((await request.post(endpoint, { data: { folderName: "x".repeat(400_000) } })).status()).toBe(413);
});

test("keyboard checklist saves only selected titles and suggests a future match locally", async ({ page }) => {
  await setCompactViewport(page);
  await seed(page);
  const batches: unknown[] = [];
  await page.route("**" + endpoint, async (route) => {
    batches.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: matches } });
  });
  const options = await create(page);
  const dialog = page.getByRole("dialog", { name: /Ditemukan 2 judul/ });
  await expect(dialog).toBeVisible();
  const first = dialog.getByRole("checkbox", { name: /Bulan Dunia bela diri/ });
  const second = dialog.getByRole("checkbox", { name: /Bintang Petualangan pendekar/ });
  await expect(first).toBeFocused();
  await first.press("Space");
  await second.press("Space");
  await expect(dialog.getByRole("button", { name: "Tambahkan (0)" })).toBeDisabled();
  await first.press("Space");
  await expect(first).toBeChecked();
  await dialog.getByLabel("Auto-suggest untuk bookmark baru").press("Space");
  await expect(dialog.getByLabel("Auto-suggest untuk bookmark baru")).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Tambahkan (1)" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Tambahkan (1)" }).press("Enter");
  await expect(options).toBeFocused();
  const state = await stored(page);
  const id = state.collections[0].id;
  expect(state.membershipsByManga).toEqual({ "private-0": [id] });
  expect(state.folderSeedTags).toEqual({ [id]: ["murim"] });
  await page.route("**/api/sources/shinigami/search**", (route) => route.fulfill({ json: { data: {
    sourceId: "shinigami", results: [{ ...searchFixtureHit.manga, title: "Pendekar", genres: ["Murim"] }], hasNextPage: false,
  } } }));
  await page.waitForLoadState("networkidle");
  await page.goto("/search?q=judul");
  await page.getByRole("button", { name: "Simpan Pendekar ke rak" }).first().press("Enter");
  await page.getByRole("button", { name: "Tambahkan", exact: true }).press("Enter");
  await expect.poll(async () => Object.values((await stored(page)).membershipsByManga)).toEqual([[id], [id]]);
  expect(batches).toEqual([{ folderName: "Murim", items: [
    { id: "item-1", title: "Bulan", vibeTags: ["murim"] },
    { id: "item-2", title: "Bintang", vibeTags: ["murim"] },
  ] }]);
});

for (const mode of ["escape", "fallback"]) {
  test(mode + " leaves the new folder empty", async ({ page }) => {
    await seed(page);
    await page.route("**" + endpoint, (route) => route.fulfill({
      json: { data: mode === "escape" ? matches : { ok: false, fallback: true } },
    }));
    const options = await create(page);
    if (mode === "escape") {
      await expect(page.getByText(/Ditemukan 2 judul/)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(options).toBeFocused();
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await stored(page)).toMatchObject({
      collections: [{ name: "Murim" }], membershipsByManga: {}, folderSeedTags: {},
    });
  });
}

test("bookmark boundary exposes retry and home on a corrupted library", async ({ page }) => {
  await seed(page, true);
  await page.goto(bookmark);
  const alert = page.getByRole("alert").filter({ hasText: "Tersimpan belum bisa dimuat" });
  await expect(alert.getByRole("button", { name: "Coba lagi" })).toBeVisible({ timeout: 20_000 });
  await expect(alert.getByRole("link", { name: "Ke Beranda" })).toHaveAttribute("href", "/");
});
