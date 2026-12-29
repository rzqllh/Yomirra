import { test, expect, type Page } from "./fixtures";
import Redis from "ioredis";
import { redisKeyNamespace } from "../src/server/lib/cache/redis-key-scope";
import { getSourceCacheKey } from "../src/server/lib/cache/source-cache-key";
import { sourceRegistry } from "../src/shared/sources/source-registry";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";

const source = {
  id: "mangadex",
  name: "MangaDex Fixture",
  language: "id",
  isEnabled: true,
  isInstalled: true,
  isDynamic: false,
  isNsfw: false,
  capabilities: { popular: true, latest: true, search: true, detail: true, chapters: true, pages: true },
};
const detailPath = `/sources/${source.id}`;
// Keep both sides of the breakpoint in the default suite and exercise the full audit range here.
const mobileWidth = process.env.V1_AUDIT === "1" ? 320 : 767;
const desktopWidth = process.env.V1_AUDIT === "1" ? 1366 : 768;

test.use({ reducedMotion: "reduce", serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("yomirra-onboarding", JSON.stringify({
      state: { hasCompletedOnboarding: true }, version: 0,
    }));
  });
  await page.route("**/api/sources/health", route => route.fulfill({ json: { data: {} } }));
  await page.route(
    url => [`/api/sources/${source.id}/latest`, `/api/sources/${source.id}/popular`].includes(url.pathname),
    route => route.fulfill({ json: { data: { mangas: [], hasNextPage: false } } }),
  );
});

async function openDetail(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  const main = page.getByRole("main");
  await expect(main).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  return main;
}

test("Sumber reports unavailable providers on their own cards without redundant notices", async ({ page }) => {
  await openDetail(page, "/sources");
  await expect(page.getByRole("complementary", { name: "Pemberitahuan sumber" })).toHaveCount(0);
  for (const name of ["WestManga", "MangaDex"]) {
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await expect(card).toContainText("Belum tersedia untuk dibaca");
    await expect(card.getByRole("checkbox", { name: `Tampilkan ${name} di Jelajah` })).not.toBeChecked();
    await expect(card.getByRole("button", { name: "Buka Jelajah" })).toHaveCount(0);
  }
});

async function expectHeading(page: Page, name: string) {
  const main = page.getByRole("main");
  await expect(main).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(main.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

async function desktopBackLink(page: Page) {
  const breadcrumb = page.getByRole("navigation", { name: "Lokasi halaman", exact: true });
  await expect(breadcrumb.getByRole("link", { name: "Sumber", exact: true }))
    .toHaveAttribute("href", "/sources");
  await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText("Katalog sumber");
  const link = page.getByRole("main").getByRole("link", { name: "Kembali ke Sumber", exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", "/sources");
  return link;
}

test("direct source detail resolves the actual name and returns to its parent on mobile and desktop", async ({ page }) => {
  // Compile the parent before timing keyboard navigation on the local dev server.
  const parent = await page.request.get("/sources");
  expect(parent.ok()).toBe(true);
  await parent.dispose();
  const previousPath = "/phase-one-source-history";
  await page.route(url => url.pathname === previousPath, route => route.fulfill({
    contentType: "text/html",
    body: "<!doctype html><title>Previous history entry</title>",
  }));
  await page.goto(previousPath);

  let releaseRegistry!: () => void;
  const pendingRegistry = new Promise<void>(resolve => { releaseRegistry = resolve; });
  let markRegistryRequested!: () => void;
  const registryRequested = new Promise<void>(resolve => { markRegistryRequested = resolve; });
  await page.route("**/api/sources", async route => {
    markRegistryRequested();
    await pendingRegistry;
    await route.fulfill({ json: { data: [source] } });
  });

  await page.setViewportSize({ width: mobileWidth, height: 720 });
  try {
    const main = await openDetail(page, detailPath);
    await registryRequested;
    await expectHeading(page, "Sumber");
    const mobileBack = main.getByRole("button", { name: "Kembali", exact: true });
    await expect(mobileBack).toBeVisible();
    releaseRegistry();
    await expect(main.getByText("Belum ada komik yang ditemukan.")).toBeVisible();
    await expectHeading(page, source.name);
    await mobileBack.press("Enter");
    await expect(page).toHaveURL(/\/sources$/);
    await page.waitForLoadState("networkidle");

    await page.setViewportSize({ width: desktopWidth, height: 720 });
    await openDetail(page, detailPath);
    await expectHeading(page, source.name);
    const back = await desktopBackLink(page);
    await expect(mobileBack).toBeHidden();
    await back.press("Enter");
    await expect(page).toHaveURL(/\/sources$/);
  } finally {
    releaseRegistry();
  }
});

test("source catalog retries and preserves sort through keyboard pagination", async ({ page }) => {
  await page.route("**/api/sources", route => route.fulfill({ json: { data: [source] } }));
  let available = false;
  await page.route(`**/api/sources/${source.id}/popular?**`, route => {
    if (!available) return route.fulfill({ status: 503, json: { error: { message: "Catalog unavailable" } } });
    const number = new URL(route.request().url()).searchParams.get("page");
    return route.fulfill({ json: { data: {
      mangas: [{ id: "work-" + number, title: "Katalog " + number, coverUrl: "", contentRating: "safe" }],
      hasNextPage: number === "1",
    } } });
  });
  const path = detailPath + "?sort=popular&page=";
  const main = await openDetail(page, path + "1");
  await expect(main.getByText("Gagal memuat data dari " + source.name + ".")).toBeVisible({ timeout: 25_000 });
  available = true;
  await main.getByRole("button", { name: "Coba lagi" }).press("Enter");
  const pager = main.getByRole("navigation", { name: "Halaman katalog" });
  await expect(pager.getByRole("button", { name: "Sebelumnya" })).toHaveJSProperty("disabled", true);
  await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
  await pager.getByRole("link", { name: "Selanjutnya" }).press("Enter");
  await expect(page).toHaveURL(path + "2");
  await expect(main.getByText("Katalog 2", { exact: true }).first()).toBeVisible();
  await expect(pager.getByRole("button", { name: "Selanjutnya" })).toHaveJSProperty("disabled", true);
  await pager.getByRole("link", { name: "Sebelumnya" }).press("Enter");
  await expect(page).toHaveURL(path + "1");
  await expect(main.getByText("Katalog 1", { exact: true }).first()).toBeVisible();
});

test("Populer Katalog lengkap opens source detail and mobile back goes to Sumber", async ({ page, baseURL }) => {
  const redisUrl = process.env.REDIS_URL;
  test.skip(
    !(process.env.CI === "true" || process.env.E2E_ISOLATED_REDIS === "1") ||
      process.env.E2E_PRODUCTION_BUILD !== "1" || !baseURL ||
      !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
      !redisUrl || !["redis", "localhost", "127.0.0.1"].includes(new URL(redisUrl).hostname),
    "Requires the production build and disposable local Redis used for server-rendered fixtures",
  );

  // The liveness endpoint used by Playwright does not open the app's lazy Redis connection.
  const health = await page.request.get("/api/health");
  expect((await health.json()).redis).toMatch(/^(ok|slow)$/);
  await health.dispose();
  const preferredLanguages = ["en", "id", "zz-XA"];
  const scope = sourceContentCacheScope({ preferredLanguages, dataSaver: true });
  const registrySource = sourceRegistry.find(item => item.id === source.id)!;
  const key = getSourceCacheKey(registrySource, "popular", `${scope}:1`);
  const redis = new Redis(redisUrl!, { keyPrefix: redisKeyNamespace, maxRetriesPerRequest: 1, connectTimeout: 2000 });
  try {
    await redis.setex(key, 120, JSON.stringify({
      data: {
        mangas: [{ id: "phase-one-popular-work", title: "Komik Populer Fixture", coverUrl: "", isNsfw: false }],
        hasNextPage: false,
      },
      expiresAt: Date.now() + 120_000,
    }));
    await page.context().addCookies([
      { name: "yomirra-source-languages", value: preferredLanguages.join(","), url: baseURL! },
      { name: "yomirra-data-saver", value: "true", url: baseURL! },
      {
        name: "yomirra-disabled-sources",
        value: encodeURIComponent(JSON.stringify(sourceRegistry.filter(item => item.id !== source.id).map(item => item.id))),
        url: baseURL!,
      },
    ]);
    await page.route("**/api/sources", route => route.fulfill({ json: { data: [source] } }));
    await page.setViewportSize({ width: mobileWidth, height: 720 });
    await page.goto("/popular", { waitUntil: "domcontentloaded" });
    await expectHeading(page, "Populer");
    const filter = page.getByRole("group", { name: "Filter sumber komik" });
    await filter.getByRole("button", { name: "MangaDex (1)", exact: true }).click();
    const catalog = page.getByRole("link", { name: "Katalog lengkap", exact: true });
    await expect(catalog).toHaveAttribute("href", `${detailPath}?sort=popular`);
    await catalog.click();
    await expect(page).toHaveURL(/\/sources\/mangadex\?sort=popular$/);
    await expectHeading(page, source.name);
    await page.getByRole("main").getByRole("button", { name: "Kembali", exact: true }).click();
    await expect(page).toHaveURL(/\/sources$/);
  } finally {
    try {
      await redis.del(key);
    } finally {
      await redis.quit();
    }
  }
});

for (const registry of ["unknown", "error"] as const) {
  test(`direct source detail keeps one heading and a parent link when the registry is ${registry}`, async ({ page }) => {
    await page.route("**/api/sources", route => registry === "error"
      ? route.fulfill({ status: 503, json: { error: { message: "Fixture registry unavailable" } } })
      : route.fulfill({ json: { data: [source] } }));
    await page.setViewportSize({ width: mobileWidth, height: 720 });
    const main = await openDetail(page, registry === "error" ? detailPath : "/sources/phase-one-unknown-source");
    if (registry === "error") {
      const alert = main.getByRole("alert");
      await expect(alert).toContainText("Gagal memuat daftar sumber.");
      const retry = alert.getByRole("button", { name: "Coba lagi", exact: true });
      await expect(retry).toBeEnabled();
      const retried = page.waitForRequest(request => new URL(request.url()).pathname === "/api/sources");
      await retry.click();
      await retried;
      await expect(retry).toBeEnabled();
    } else {
      await expect(main.getByText("Sumber tidak ditemukan.", { exact: true })).toBeVisible();
    }
    await expectHeading(page, "Sumber");
    await expect(main.getByRole("button", { name: "Kembali", exact: true })).toBeVisible();

    await page.setViewportSize({ width: desktopWidth, height: 720 });
    await expectHeading(page, "Sumber");
    await desktopBackLink(page);
  });
}
