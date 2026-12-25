import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.describe.configure({ timeout: 90_000 });

const sourceId = searchFixtureHit.sourceId;
const cron = "/api/cron/micro-shelves";
const shelves = "/api/explore/shelves";
test.beforeEach(async ({ page }) => {
  await prepareTitleSearch(page);
  await page.route("**/api/explore/shelves**", (route) => route.continue());
});

test("only the protected POST can publish and malformed source filters are rejected", async ({ request }) => {
  expect((await request.get(cron)).status()).toBe(405);
  expect((await request.post(cron)).status()).toBe(401);
  expect((await request.post(cron, { headers: { Authorization: "Bearer " + randomUUID() } })).status()).toBe(401);
  expect((await request.get(shelves + "?source=")).status()).toBe(400);
});

test("the mock cron publishes once and retained shelf API returns only local, playable titles", async ({ page, baseURL }) => {
  const secret = process.env.YOMIRRA_E2E_CRON_SECRET;
  test.skip(!secret || process.env.YOMIRRA_E2E_MOCK_GEMINI !== "1" || process.env.E2E_PRODUCTION_BUILD === "1",
    "Requires the isolated development mock gateway");
  await withIsolatedRedis(baseURL, async (seed) => {
    const prefix = "yomirra:canonical:v1:";
    const ids = ["series-1", "series-2", "series-3", "series-4"];
    const at = new Date().toISOString();
    await seed(prefix + "series-index", ids);
    for (const id of ids) {
      const key = prefix + "mapping:" + sourceId + ":" + id;
      await seed(prefix + "series:" + id, {
        canonicalId: id, primaryTitle: "Cerita " + id, format: "manga", vibeTags: ["action"],
        enrichmentVersion: 1, createdAt: at, updatedAt: at,
      });
      await seed(prefix + "mapping-index:" + id, [key]);
      await seed(key, { id, canonicalId: id, sourceId, sourceSlug: id, sourceTitle: id,
        sourceUrl: "https://example.test/" + id, matchConfidence: 1, lastVerifiedAt: at });
    }
    const publish = () => page.request.post(cron, { headers: { Authorization: "Bearer " + secret } });
    const first = await publish();
    expect(first.status()).toBe(200);
    const outcome = await first.json();
    if (outcome.reason === "already_published") expect(outcome.attempts).toBe(0);
    else expect(outcome).toMatchObject({ published: 4, reason: null });
    expect(await (await publish()).json()).toMatchObject({ attempts: 0, reason: "already_published" });
    const response = await page.request.get(shelves + "?source=" + sourceId);
    expect(response.status()).toBe(200);
    const body = (await response.json()).data as Array<{ items: Array<{ sourceId: string; manga: { title: string; id: string } }> }>;
    expect(body).toHaveLength(4);
    const items = body.flatMap(shelf => shelf.items);
    expect(items.length).toBeGreaterThan(0);
    for (const id of ids) expect(items.some(item => item.sourceId === sourceId && item.manga.title === "Cerita " + id && item.manga.id === id)).toBe(true);
  });
});
