import { randomUUID } from "node:crypto";
import { setCompactViewport, test, expect } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";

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

test("stored radar filters intersect across the catalog and detail renders the same badges", async ({ page, baseURL }) => {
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
    await seed("source:" + sourceId + ":manga:" + scope + ":" + ids[0], { expiresAt, data: {
      id: ids[0], title: "Radar Moon", coverUrl: "", contentRating: "safe", description: "Plain", genres: [], status: "ONGOING",
    } });
    await seed("source:" + sourceId + ":chapters:" + scope + ":" + ids[0], { expiresAt, data: [] });
    await page.context().addCookies([{ name: "yomirra-source-languages", value: "id,en", url: baseURL! }]);
    const radar = await page.request.get("/api/explore/radar?source=" + sourceId);
    expect(await radar.json()).toMatchObject({ data: { total: 3 } });
    // Compile the detail route before entering Jelajah so Fast Refresh cannot interrupt navigation.
    const detailPath = "/manga/" + sourceId + "/" + ids[0];
    const detail = await page.request.get(detailPath);
    expect((await detail.text()).includes("Sinopsis Radar Moon")).toBe(true);
    const ai: string[] = [];
    page.on("request", (req) => {
      if (/\/api\/(ai|search)\/|generativelanguage/.test(req.url())) ai.push(new URL(req.url()).pathname);
    });
    await page.goto(library);
    const toggle = page.getByRole("button", { name: "Radar pembaca", exact: true });
    await expect(toggle).toBeEnabled({ timeout: 20_000 });
    await toggle.press("Enter");
    const panel = page.getByRole("region", { name: "Hasil radar pembaca" });
    await expect(panel).toContainText("3 komik cocok", { timeout: 20_000 });
    await panel.getByRole("button", { name: "Dark" }).press("Enter");
    await expect(panel).toContainText("2 komik cocok");
    await panel.getByRole("button", { name: "Non-harem" }).press("Space");
    await expect(panel).toContainText("1 komik cocok");
    await expect(panel).toContainText("Radar Moon");
    await expect(panel).not.toContainText("Radar Sun");
    await panel.getByRole("button", { name: "Light" }).press("Enter");
    await expect(panel.getByText("Tidak ada komik yang cocok")).toBeVisible();
    await panel.getByRole("button", { name: "Atur ulang radar" }).press("Enter");
    await expect(panel).toContainText("3 komik cocok");
    expect(ai).toEqual([]);
    const mounted = page.waitForResponse("**/api/metadata/rating-batch");
    await panel.getByRole("link", { name: /Radar Moon/ }).press("Enter");
    await expect(page).toHaveURL((url) => url.pathname === detailPath, { timeout: 20_000 });
    await mounted;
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

test("keyboard pagination disables the edges and changing a chip returns to page one", async ({ page }) => {
  await setCompactViewport(page);
  await page.route("**/api/explore/radar**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get("page"));
    const filtered = params.getAll("chip").includes("tone:dark");
    const title = (filtered ? "Gelap " : "Komik ") + current;
    return route.fulfill({ json: { data: {
      items: [{ sourceId, manga: { ...searchFixtureHit.manga, title } }],
      facets: { tone: ["dark"], pacing: [], mcArchetype: [], flags: [] },
      total: filtered ? 1 : 25, hasNextPage: current === 1 && !filtered,
    } } });
  });
  await page.goto(library);
  await page.getByRole("button", { name: "Radar pembaca" }).press("Enter");
  const panel = page.getByRole("region", { name: "Hasil radar pembaca" });
  const previous = panel.getByRole("button", { name: "Sebelumnya" });
  const next = panel.getByRole("button", { name: "Berikutnya" });
  await expect(previous).toBeDisabled();
  await next.press("Enter");
  await expect(panel).toContainText("Komik 2");
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();
  const chip = panel.getByRole("button", { name: "Dark" });
  await chip.press("Space");
  await expect(panel).toContainText("Gelap 1");
  await expect(chip).toBeFocused();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(next).toHaveCount(0);
  expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("radar exposes retry and keyboard return when no metadata is published", async ({ page }) => {
  let unavailable = true;
  await page.route("**/api/explore/radar**", (route) => unavailable
    ? route.fulfill({ status: 503, body: "unavailable" })
    : route.fulfill({ json: { data: { items: [], total: 0, facets: { tone: [], pacing: [], mcArchetype: [], flags: [] } } } }));
  await page.goto(library);
  await page.getByRole("button", { name: "Radar pembaca" }).press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Radar pembaca belum bisa dimuat" })).toBeVisible();
  unavailable = false;
  await page.getByRole("button", { name: "Coba lagi" }).press("Enter");
  await expect(page.getByText("Belum ada data radar")).toBeVisible();
  await page.getByRole("button", { name: "Kembali ke katalog" }).press("Enter");
  await expect(page.getByRole("button", { name: "Katalog", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Katalog", exact: true })).toBeFocused();
});

test("the Explore route boundary keeps recovery actions for render failures", async ({ page }) => {
  await page.route("**/api/explore/radar**", (route) => route.fulfill({ json: { data: { facets: null } } }));
  await page.goto(library);
  await page.getByRole("button", { name: "Radar pembaca" }).press("Enter");
  const boundary = page.getByRole("alert").filter({ hasText: "Jelajah belum bisa dimuat" });
  await expect(boundary).toBeVisible();
  await expect(boundary.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
  await expect(boundary.getByRole("link", { name: "Ke Beranda" })).toHaveAttribute("href", "/");
});
