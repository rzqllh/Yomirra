import { setCompactViewport, expect, test, type Page } from "./fixtures";
import { prepareTitleSearch } from "./search-fixture";
import { EXPLICIT_DOWNLOADS_CACHE_NAME, PWA_CACHE_VERSION } from "../../src/shared/lib/pwa-cache-policy";

test.use({ serviceWorkers: "block", actionTimeout: 15_000 });
test.describe.configure({ timeout: 120_000 });
const bookmark = "/bookmark?tab=collection";
const offlinePath = "/offline-images/shinigami::b::1/0";

test.beforeAll(async ({ request }) => {
  await request.get(bookmark, { timeout: 100_000 });
});

test.beforeEach(async ({ page }) => {
  await prepareTitleSearch(page);
  await page.route("**/api/library/mappings", (route) => route.fulfill({ json: { data: [] } }));
  await page.addInitScript(({ version, offlinePath }) => {
    if (sessionStorage.getItem("bulk")) return;
    sessionStorage.setItem("bulk", "1");
    const date = "2026-01-01";
    const items = Object.fromEntries(["a", "b"].map((mangaId, i) => [mangaId, {
      sourceId: "shinigami", mangaId, id: mangaId, title: i ? "Bintang" : "Bulan",
      isBookmarked: true, updatedAt: date, addedAt: date, coverUrl: "/cover.png",
    }]));
    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { checkOnAppStart: false } }));
    localStorage.setItem("yomirra-library", JSON.stringify({ version: 1, state: { items } }));
    localStorage.setItem("yomirra-collections", JSON.stringify({ version: 1, state: {
      collections: ["Pagi", "Siang", "Sore"].map((name, sortOrder) => ({
        name, id: name, sortOrder, addedAt: date, updatedAt: date,
      })),
      membershipsByManga: { a: ["Pagi", "Siang"], b: ["Siang"] }, readingStatusByManga: { b: "reading" },
    } }));
    const id = "shinigami::b::1";
    localStorage.setItem("yomirra-downloads", JSON.stringify({ version, state: { downloads: { [id]: {
      id, sourceId: "shinigami", mangaId: "b", chapterId: "1", mangaTitle: "Bintang", chapterTitle: "Chapter 1",
      pages: [{ status: "cached", offlineUrl: offlinePath, index: 0, originalUrl: "/sample.png" }],
      status: "downloaded", progress: 100, downloadedPages: 1, totalPages: 1, createdAt: 1, updatedAt: 1,
    } } } }));
  }, { version: PWA_CACHE_VERSION, offlinePath });
  await page.goto(bookmark);
  await expect(page.getByRole("button", { name: "Opsi lainnya" })).toBeVisible({ timeout: 30_000 });
});

function stored(page: Page, name = "collections") {
  return page.evaluate((key) => JSON.parse(localStorage.getItem("yomirra-" + key)!).state, name);
}

async function apply(page: Page, value: string) {
  await page.getByRole("button", { name: "Opsi lainnya" }).press("Enter");
  await page.getByRole("menuitem", { name: "Pilih beberapa" }).press("Enter");
  const confirm = page.getByRole("button", { name: "Terapkan" });
  await expect(confirm).toBeDisabled();
  await page.getByRole("checkbox", { name: "Pilih Bulan" }).press("Space");
  await expect(page.getByRole("checkbox", { name: "Pilih Bulan" })).toBeChecked();
  await page.getByRole("button", { name: "Pilih Semua" }).press("Enter");
  await page.getByLabel("Tindakan untuk pilihan").selectOption(value);
  await confirm.press("Enter");
  const undo = page.getByRole("button", { name: "Urungkan", exact: true });
  await expect(undo).toBeVisible();
  return undo;
}

test("keyboard bulk move and status restore the exact selection", async ({ page }) => {
  await setCompactViewport(page);
  const before = await stored(page);
  const undo = await apply(page, "folder-Sore");
  expect((await stored(page)).membershipsByManga).toEqual({ a: ["Sore"], b: ["Sore"] });
  await undo.press("Enter");
  await expect(undo).toHaveCount(0);
  expect((await stored(page)).membershipsByManga).toEqual(before.membershipsByManga);
  const status = await apply(page, "completed");
  expect((await stored(page)).readingStatusByManga).toEqual({ a: "completed", b: "completed" });
  await status.press("Enter");
  await expect.poll(async () => (await stored(page)).readingStatusByManga).toEqual(before.readingStatusByManga);
});

test("unread toggle and undo preserve prior markers", async ({ page }) => {
  const undo = await apply(page, "unread");
  expect((await stored(page, "updates")).items).toMatchObject({ a: { manualUnread: true }, b: { manualUnread: true } });
  await undo.press("Space");
  await expect.poll(async () => (await stored(page, "updates")).items).toEqual({});
});

test("clears selected offline pages and restores the cache on undo", async ({ page }) => {
  await page.evaluate(async ({ name, path }) => {
    await (await caches.open(name)).put(path, new Response("saved-page"));
  }, { name: EXPLICIT_DOWNLOADS_CACHE_NAME, path: offlinePath });
  const read = () => page.evaluate(async (path) => (await caches.match(path))?.text(), offlinePath);
  const undo = await apply(page, "offline");
  expect(await read()).toBeUndefined();
  await undo.press("Enter");
  await expect.poll(read).toBe("saved-page");
});

test("keyboard folder reorder, pin and offline sort survive reload", async ({ page }) => {
  await page.getByRole("button", { name: "Siang, 2 judul" }).press("Enter");
  await page.getByRole("button", { name: "Geser Siang ke kiri" }).press("Enter");
  await expect(page.getByRole("button", { name: "Geser Siang ke kiri" })).toBeDisabled();
  await page.getByRole("button", { name: "Sore, 0 judul" }).press("Enter");
  await page.getByRole("button", { name: "Sematkan Sore" }).press("Space");
  await page.getByRole("button", { name: "Semua koleksi kamu" }).press("Enter");
  await page.getByRole("button", { name: "Filter dan urutan" }).press("Enter");
  await page.getByRole("button", { name: "Tersedia offline" }).press("Enter");
  await page.getByRole("button", { name: "Terapkan" }).press("Enter");
  await page.reload();
  await expect(page.getByRole("button", { name: "Filter dan urutan, 1 aktif" })).toBeVisible({ timeout: 25_000 });
  expect((await stored(page)).collections.map((row: { id: string }) => row.id)).toEqual(["Sore", "Siang", "Pagi"]);
  await page.getByRole("button", { name: "Sore, 0 judul" }).press("Enter");
  await expect(page.getByRole("button", { name: "Sematkan Sore" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Semua koleksi kamu" }).press("Enter");
  await expect(page.getByText(/^(Bintang|Bulan)$/).first()).toHaveText("Bintang");
});

test("drag moves a folder and an empty offline selection fails without removing bookmarks", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  const first = page.getByRole("button", { name: "Pagi, 1 judul" });
  const second = page.getByRole("button", { name: "Siang, 2 judul" });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await first.dispatchEvent("dragstart", { dataTransfer: transfer });
  await second.dispatchEvent("dragover", { dataTransfer: transfer });
  await second.dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
  expect((await stored(page)).collections.map((row: { id: string }) => row.id)).toEqual(["Siang", "Pagi", "Sore"]);
  await page.getByRole("button", { name: "Opsi lainnya" }).press("Enter");
  await page.getByRole("menuitem", { name: "Pilih beberapa" }).press("Enter");
  const checkbox = page.getByRole("checkbox", { name: "Pilih Bulan" });
  await checkbox.press("Space");
  await page.getByLabel("Tindakan untuk pilihan").selectOption("offline");
  await page.getByRole("button", { name: "Terapkan" }).press("Enter");
  await expect(page.getByText("Tidak ada unduhan yang sudah selesai.")).toBeVisible();
  await expect(checkbox).toBeChecked();
  expect(Object.keys((await stored(page, "library")).items)).toHaveLength(2);
});
