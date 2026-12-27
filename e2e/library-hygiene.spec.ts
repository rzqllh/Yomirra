import { randomUUID } from "node:crypto";
import { setCompactViewport, expect, test, type Page } from "./fixtures";
import { prepareTitleSearch } from "./search-fixture";
import { withIsolatedRedis } from "./isolated-redis";

test.use({ serviceWorkers: "block", actionTimeout: 15_000 });
test.describe.configure({ timeout: 120_000 });
const bookmark = "/bookmark?tab=collection";
const endpoint = "/api/library/mappings";
const refs = [{ sourceId: "shinigami", mangaId: "bulan" }, { sourceId: "kiryuu", mangaId: "moon" }];
const data = refs.map((ref) => ({ ...ref, canonicalId: "same" }));

test.beforeAll(async ({ request }) => {
  await request.get(bookmark, { timeout: 100_000 });
});

async function seed(page: Page, count: number) {
  await prepareTitleSearch(page);
  await page.addInitScript((saved) => {
    if (sessionStorage.getItem("hygiene")) return;
    sessionStorage.setItem("hygiene", "1");
    function persist(name: string, state: unknown, version = 1) {
      localStorage.setItem("yomirra-" + name, JSON.stringify({ version, state }));
    }
    const items = Object.fromEntries(saved.map((ref, i) => ["saved-" + i, {
      ...ref, id: "saved-" + i, title: "Bulan", coverUrl: "/cover.png", isBookmarked: true,
      addedAt: "2026-01-01", updatedAt: "2026-01-02", lastReadAt: "2026-01-02",
      lastReadChapterId: "opaque-" + i, lastReadChapterTitle: i ? "Chapter 8" : "Ch. 45.5",
    }]));
    persist("settings", { checkOnAppStart: false }, 7);
    persist("source-preferences", { disabledSources: [], hiddenFromHomeSources: [] }, 2);
    persist("source-health", { healthBySource: {
      shinigami: { status: "offline", latencyMs: 5000, lastSuccessAt: 0, lastErrorAt: Date.now(), consecutiveFailures: 3 },
      kiryuu: { status: "online", latencyMs: 100, lastSuccessAt: Date.now(), consecutiveFailures: 0 },
    } });
    persist("library", { items });
    persist("collections", {
      collections: saved.map((_, i) => ({
        id: "folder-" + i, name: i ? "Malam" : "Pagi", sortOrder: i, createdAt: "2026-01-01", updatedAt: "2026-01-02",
      })),
      membershipsByManga: Object.fromEntries(saved.map((_, i) => ["saved-" + i, ["folder-" + i]])),
    });
  }, refs.slice(0, count));
}

function library(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-library")!).state.items);
}

test("mapping API rejects private payloads and returns only public mirror references", async ({ request, baseURL }) => {
  expect((await request.post(endpoint, { data: [{ ...refs[0], notes: "private" }] })).status()).toBe(400);
  await withIsolatedRedis(baseURL, async (put) => {
    const id = randomUUID();
    const prefix = "yomirra:canonical:v1:";
    const bindings = refs.map(({ sourceId }) => ({ sourceId, mangaId: randomUUID() }));
    const keys = bindings.map((ref) => prefix + "mapping:" + ref.sourceId + ":" + ref.mangaId);
    await put(prefix + "mapping-index:" + id, keys);
    for (const [index, ref] of bindings.entries()) {
      await put(keys[index], {
        id: randomUUID(), canonicalId: id, sourceId: ref.sourceId, sourceSlug: ref.mangaId,
        sourceTitle: "Bulan", sourceUrl: "https://example.test/" + ref.mangaId,
        matchConfidence: 1, lastVerifiedAt: new Date().toISOString(),
      });
    }
    const response = await request.post(endpoint, { data: [bindings[0]] });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const rows = (await response.json()).data;
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining(bindings.map((ref) => ({ ...ref, canonicalId: id }))));
  });
});

test("keyboard merge retains the furthest progress, both folders and the working source after reload", async ({ page }) => {
  await setCompactViewport(page);
  await seed(page, 2);
  const lookups: unknown[] = [];
  const ai: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/ai\/|generativelanguage/.test(req.url())) ai.push(req.url());
  });
  await page.route("**" + endpoint, (route) => {
    lookups.push(route.request().postDataJSON());
    return route.fulfill({ json: { data } });
  });
  await page.goto(bookmark);
  await page.locator("summary").filter({ hasText: "Periksa koleksi" }).click();
  const panel = page.getByRole("region", { name: "Periksa koleksi" });
  await expect(panel).toContainText("Kiryuu", { timeout: 30_000 });
  await expect(panel).toContainText("45.5");
  expect(lookups[0]).toEqual(refs);
  await panel.getByRole("button", { name: "Gabungkan" }).press("Enter");
  await expect.poll(async () => Object.keys(await library(page))).toEqual(["saved-1"]);
  await expect(panel).toHaveCount(0);
  await page.reload();
  for (const folder of ["Pagi", "Malam"]) {
    const filter = page.getByRole("button", { name: folder + ", 1 judul" });
    await expect(filter).toBeVisible({ timeout: 20_000 });
    await filter.press("Enter");
    await expect(page.getByText("Bulan", { exact: true }).first()).toBeVisible();
  }
  const savedCard = page.locator('[data-manga-card="grid"]').filter({ has: page.getByRole("heading", { name: "Bulan", exact: true }) });
  await expect(savedCard).toBeVisible();
  await expect(savedCard.locator('[data-card-slot="release-time"]')).toHaveCount(0);
  await savedCard.screenshot({ path: test.info().outputPath("library-grid-no-invented-release.png"), animations: "disabled" });
  expect((await library(page))["saved-1"]).toMatchObject({
    canonicalId: "same", primarySourceId: "kiryuu", savedTitleAliases: ["saved-0"],
    lastReadChapter: 45.5, lastReadChapterId: "opaque-1",
    progressBySource: { [JSON.stringify(["shinigami", "bulan"])]: { lastReadChapterId: "opaque-0" } },
  });
  expect(ai).toEqual([]);
});

test("failed lookup retries and migrates without copying an opaque chapter ID to another source", async ({ page }) => {
  await seed(page, 1);
  let failed = true;
  await page.route("**" + endpoint, (route) => failed
    ? route.fulfill({ status: 503, json: { data: [] } }) : route.fulfill({ json: { data } }));
  await page.goto(bookmark);
  await page.locator("summary").filter({ hasText: "Periksa koleksi" }).click();
  const retry = page.getByRole("button", { name: "Periksa sumber lagi" });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  failed = false;
  await retry.press("Enter");
  await page.getByRole("button", { name: "Pindah ke Kiryuu" }).press("Enter");
  await expect.poll(async () => (await library(page))["saved-0"]).toMatchObject({
    primarySourceId: "kiryuu", primaryMangaId: "moon", lastReadChapter: 45.5,
    progressBySource: { [JSON.stringify(["shinigami", "bulan"])]: { lastReadChapterId: "opaque-0" } },
  });
  expect((await library(page))["saved-0"].lastReadChapterId).toBeUndefined();
  await expect(page.getByRole("button", { name: "Pagi, 1 judul" })).toBeVisible();
});
