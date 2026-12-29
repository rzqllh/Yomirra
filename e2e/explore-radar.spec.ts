import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";
import { getSourceCacheKey } from "../src/server/lib/cache/source-cache-key";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";
import { sourceRegistry } from "../src/shared/sources/source-registry";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
// A cold Next dev server compiles the catalog, API and detail routes separately.
test.describe.configure({ timeout: 90_000 });
const sourceId = searchFixtureHit.sourceId;
const library = "/library?source=" + sourceId;

test.beforeEach(async ({ page }) => {
  await prepareTitleSearch(page);
  await page.route("**/api/metadata/rating-batch", (route) => route.fulfill({ json: { data: {} } }));
  await page.route("**/api/search/related**", (route) => route.fulfill({ json: { data: [] } }));
  await page.route("**/api/sources/shinigami/latest**", (route) =>
    route.fulfill({ json: { data: { mangas: [], hasNextPage: false } } }));
  await page.route("**/api/explore/radar**", (route) => route.continue());
});

test("reader radar rejects invalid filters", async ({ request }) => {
  expect((await request.get("/api/explore/radar?chip=bad")).status()).toBe(400);
});

test("stored radar filters intersect through the retained API and detail renders the same badges", async ({ page, baseURL }) => {
  await withIsolatedRedis(baseURL, async (seed) => {
    const prefix = "yomirra:canonical:v1:";
    const at = "2026-12-19T00:00:00.000Z";
    const titles = ["Moon", "Sun", "Star"];
    const ids = titles.map(() => randomUUID());
    await seed(prefix + "series-index", ids);
    for (const [index, id] of ids.entries()) {
      const title = "Radar " + titles[index];
      const mappingKey = prefix + "mapping:" + sourceId + ":" + id;
      await seed(prefix + "series:" + id, {
        canonicalId: id, primaryTitle: title, format: "manga", cleanedSynopsis: "Sinopsis " + title,
        readerRadar: { mcArchetype: "anti-hero", tone: [index === 2 ? "light" : "dark"],
          pacing: "slow-burn", flags: [index === 1 ? "harem" : "non-harem"] },
        vibeTags: ["adventure"], enrichmentVersion: 1, createdAt: at, updatedAt: at,
      });
      await seed(prefix + "mapping-index:" + id, [mappingKey]);
      await seed(mappingKey, { id, canonicalId: id, sourceId, sourceSlug: id, sourceTitle: title,
        sourceUrl: "https://example.test/" + id, matchConfidence: 1, lastVerifiedAt: at });
    }
    const expiresAt = Date.now() + 240_000;
    const scope = sourceContentCacheScope();
    const radarSource = sourceRegistry.find((item) => item.id === sourceId)!;
    await seed(getSourceCacheKey(radarSource, "manga", `${scope}:${ids[0]}`), { expiresAt, data: {
      id: ids[0], title: "Radar Moon", coverUrl: "", contentRating: "safe", description: "Plain", genres: [], status: "ONGOING",
    } });
    await seed(getSourceCacheKey(radarSource, "chapters", `${scope}:${ids[0]}`), { expiresAt, data: [] });
    await page.context().addCookies([{ name: "yomirra-source-languages", value: "id,en", url: baseURL! }]);
    const radar = await page.request.get("/api/explore/radar?source=" + sourceId);
    expect(await radar.json()).toMatchObject({ data: { total: 3 } });
    // Compile the detail route before entering Jelajah so Fast Refresh cannot interrupt navigation.
    const detailPath = "/manga/" + sourceId + "/" + ids[0];
    const detail = await page.request.get(detailPath);
    expect((await detail.text()).includes("Sinopsis Radar Moon")).toBe(true);
    const query = async (...chips: string[]) => {
      const params = new URLSearchParams({ source: sourceId });
      for (const chip of chips) params.append("chip", chip);
      return (await (await page.request.get("/api/explore/radar?" + params)).json()).data;
    };
    expect((await query("tone:dark")).total).toBe(2);
    const intersect = await query("tone:dark", "flags:non-harem");
    expect(intersect.total).toBe(1);
    expect(intersect.items[0].manga.title).toBe("Radar Moon");
    expect((await query("tone:dark", "tone:light", "flags:non-harem")).total).toBe(0);
    expect((await query()).total).toBe(3);
    await page.goto(detailPath);
    const info = page.getByRole("tab", { name: "Sinopsis & Info" });
    if (page.viewportSize()!.width < 768) {
      await info.press("Enter");
      await expect(info).toHaveAttribute("aria-selected", "true");
    } else {
      await expect(info).toBeHidden();
    }
    const badges = page.getByRole("region", { name: "Radar pembaca" });
    await expect(badges).toBeVisible({ timeout: 25_000 });
    for (const label of ["Anti hero", "Dark", "Slow burn", "Non-harem"]) {
      await expect(badges.getByText(label, { exact: true })).toBeVisible();
    }
    expect(await badges.locator("dd > div").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(badges).toBeVisible();
    await expect(badges.getByText("Non-harem")).toBeVisible();
  });
});

test("Jelajah no longer shows the Radar or weekly shelf tabs and does not request retired panels", async ({ page }) => {
  const oldRequests: string[] = [];
  page.on("request", request => {
    if (/\/api\/explore\/(radar|shelves)/.test(request.url())) oldRequests.push(request.url());
  });
  await page.goto(library);
  await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: /Saring bacaan/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Radar pembaca", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pilihan pekan ini", exact: true })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Tampilan Jelajah" })).toHaveCount(0);
  expect(oldRequests).toEqual([]);
});
