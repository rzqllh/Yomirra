import { expect, type Page } from "./fixtures";

export const searchFixtureHit = {
  sourceId: "shinigami",
  manga: { id: "moon", title: "Moon Knight Academy", canonicalId: "academy", coverUrl: "", contentRating: "safe" },
};

export async function prepareTitleSearch(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("yomirra-onboarding", JSON.stringify({
      state: { hasCompletedOnboarding: true, _hasHydrated: true }, version: 0,
    }));
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const sourceId = searchFixtureHit.sourceId;
    if (path === "/api/site/config") return route.fulfill({ json: { unifiedCatalogMode: "off", features: {} } });
    let data: unknown;
    if (path === "/api/sources") data = [{
      id: sourceId, name: "Source A", isEnabled: true, isInstalled: true, isNsfw: false, isDynamic: false,
      capabilities: { search: true, popular: true, latest: true, detail: true, chapters: true, pages: true },
    }];
    else if (path === "/api/sources/" + sourceId + "/search") data = {
      sourceId, results: [{ ...searchFixtureHit.manga, id: "keyword", title: "Hasil judul biasa" }], hasNextPage: false,
    };
    else if (path.includes("/manga/")) data = { ...searchFixtureHit.manga, description: "Sinopsis lokal" };
    else if (path === "/api/sources/" + sourceId + "/popular") data = { mangas: [], hasNextPage: false };
    else if (path === "/api/sources/nsfw-ids") data = [];
    else if (path === "/api/sources/health") data = {};
    else if (path === "/api/search/intelligence") data = { semanticAvailable: false, scores: {}, catalogMatches: [] };
    else return route.continue();
    return route.fulfill({ json: { data } });
  });
}

export async function openSearchMode(page: Page, mode: string) {
  await page.goto("/search?q=judul");
  await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 15_000 });
  const toggle = page.getByRole("button", { name: mode, exact: true });
  await expect(page.getByRole("button", { name: "Source A", exact: true })).toBeVisible({ timeout: 20_000 });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
}
