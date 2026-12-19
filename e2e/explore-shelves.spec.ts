import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";
import { prepareTitleSearch, searchFixtureHit } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });
test.describe.configure({ timeout: 90_000 });

const sourceId = searchFixtureHit.sourceId;
const cron = "/api/cron/micro-shelves";
const shelves = "/api/explore/shelves";
const label = "Pilihan pekan ini";

async function open(page: Page) {
  await page.goto("/library?source=" + sourceId);
  const button = page.getByRole("button", { name: label });
  await expect(button).toBeEnabled({ timeout: 20000 });
  await button.press("Enter");
  return button;
}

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

test("the mock cron publishes once and Explore renders only local, playable titles", async ({ page, baseURL }) => {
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
    const calls: string[] = [];
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (/generativelanguage|\/api\/(ai|search|cron)\/|\/api\/sources\/[^/]+\/manga\//.test(url.href)) calls.push(url.pathname);
    });
    await page.setViewportSize({ width: 320, height: 740 });
    await expect(await open(page)).toHaveAttribute("aria-pressed", "true");
    const panel = page.getByRole("region", { name: label, exact: true });
    await expect(panel.getByRole("heading", { level: 2 })).toHaveCount(4, { timeout: 20000 });
    for (const id of ids) {
      const link = panel.getByRole("link", { name: "Lihat Cerita " + id });
      await link.scrollIntoViewIfNeeded();
      await expect(link).toHaveAttribute("href", new RegExp("^/manga/" + sourceId + "/" + id + "(\\?|$)"));
    }
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(calls).toEqual([]);
  });
});

test("shelf errors retry and the empty action restores catalog focus", async ({ page }) => {
  let unavailable = true;
  await page.route("**/api/explore/shelves**", (route) => unavailable
    ? route.fulfill({ status: 503, body: "unavailable" }) : route.fulfill({ json: { data: [] } }));
  await open(page);
  const alert = page.getByRole("alert").filter({ hasText: "Pilihan pekan ini belum bisa dimuat" });
  await expect(alert).toBeVisible();
  unavailable = false;
  await alert.getByRole("button", { name: "Coba lagi" }).press("Enter");
  await expect(page.getByText("Belum ada pilihan pekan ini")).toBeVisible();
  await page.getByRole("button", { name: "Kembali ke katalog" }).press("Enter");
  await expect(page.getByRole("button", { name: "Katalog", exact: true })).toBeFocused();
});

test("an unexpected render error keeps the Jelajah route recovery actions", async ({ page }) => {
  await page.route("**/api/explore/shelves**", (route) => route.fulfill({ json: { data: [{ items: null }] } }));
  await open(page);
  const boundary = page.getByRole("alert").filter({ hasText: "Jelajah belum bisa dimuat" });
  await expect(boundary.getByRole("button", { name: "Coba lagi" })).toBeEnabled();
  await expect(boundary.getByRole("link", { name: "Ke Beranda" })).toHaveAttribute("href", "/");
});
