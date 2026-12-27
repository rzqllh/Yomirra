import Redis from "ioredis";
import { expect, type Page } from "./fixtures";
import { redisKeyNamespace } from "../src/server/lib/cache/redis-key-scope";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";
import { cardMetadataFixture } from "./card-layout-fixture";
import { sourceRegistry } from "../src/shared/sources/source-registry";

// Keep the server-rendered spotlight deterministic even when CI has no upstream access.
export async function openHomeWithFeed(page: Page, baseURL: string | undefined) {
  const redisUrl = process.env.REDIS_URL;
  if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
    process.env.E2E_PRODUCTION_BUILD !== "1" ||
    !(process.env.CI === "true" || process.env.E2E_ISOLATED_REDIS === "1") ||
    !redisUrl || !["redis", "localhost", "127.0.0.1"].includes(new URL(redisUrl).hostname)) {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 15_000 });
    return;
  }
  // New readers must see the feed under the default client-side source policy.
  const sourceId = "shinigami";
  const languages = ["id", "en", "zz-HM"];
  const disabled = sourceRegistry.filter(item => item.id !== sourceId).map(item => item.id);
  await page.context().addCookies([
    { name: "yomirra-disabled-sources", value: encodeURIComponent(JSON.stringify(disabled)), url: baseURL },
    { name: "yomirra-source-languages", value: languages.join(","), url: baseURL },
    { name: "yomirra-data-saver", value: "true", url: baseURL },
  ]);
  const health = await page.request.get("/api/health");
  expect((await health.json()).redis).toMatch(/^(ok|slow)$/);
  const scope = sourceContentCacheScope({ preferredLanguages: languages, dataSaver: true });
  const key = `source:feed:unified:v1:${sourceId}:${scope}`;
  const redis = new Redis(redisUrl, { keyPrefix: redisKeyNamespace, maxRetriesPerRequest: 1 });
  const feed = Array.from({ length: 12 }, (_, index) => ({
    sourceId, id: "featured-" + index, sourceName: "Katalog", title: index % 2 === 0 ? "Komik pilihan " + index : "Kisah seorang pembaca yang mencari perpustakaan tersembunyi di kota tua " + index,
    ...cardMetadataFixture, genres:["Action","Fantasy","Adventure","Mystery","Drama","Supernatural","Historical","School Life","Comedy","Martial Arts"], rating: 8.6, coverUrl: "", contentRating: "safe", isNsfw: false,
  }));
  try {
    await redis.setex(key, 120, JSON.stringify({
      data: { unifiedLatest: feed, unifiedPopular: feed }, expiresAt: Date.now() + 120000,
    }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator("#spotlight-section")).toBeVisible();
  } finally {
    try {
      await redis.del(key);
    } finally {
      redis.disconnect();
    }
  }
}
