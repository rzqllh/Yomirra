import { test, expect, type Page } from "./fixtures";
import { cardMetadataFixture, expectListCardGeometry, longCardFixtureTitle } from "./card-layout-fixture";

// Fixture-backed requests must reach Playwright routing. The PWA suite exercises the real worker.
test.use({ serviceWorkers: "block" });
async function prepareDiscovery(page: Page) {
  // These fixtures test explicitly selected sources, including providers
  // that are intentionally disabled by default for ordinary users.
  await page.context().addCookies([{
    name: "yomirra-disabled-sources",
    value: encodeURIComponent("[]"),
    url: process.env.BASE_URL || "http://localhost:3000",
  }]);
  await page.addInitScript(() => {
    localStorage.setItem("yomirra-source-preferences", JSON.stringify({
      state: { disabledSources: [], hiddenFromHomeSources: [] },
      version: 2,
    }));
    localStorage.setItem("yomirra-onboarding", JSON.stringify({ state: { hasCompletedOnboarding: true, _hasHydrated: true }, version: 0 }));
    localStorage.setItem("yomirra-search-filters", JSON.stringify({ state: { selectedSources: ["komiku"], hasCustomizedSources: true, genres: [], formats: [], status: "", sort: "popular" }, version: 2 }));
  });
  const sources = ["komiku", "mangadex"].map((id) => ({
    id, name: id === "komiku" ? "Source A" : "Source B", isEnabled: true, isInstalled: true, isNsfw: false, isDynamic: false, status: "online",
    capabilities: { popular: true, latest: true, search: true, detail: true, chapters: true, pages: true, filters: true },
  }));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    let data: unknown;
    if (url.pathname === "/api/site/config") return route.fulfill({ json: {
      unifiedCatalogMode: "off", features: { semanticSearchEnabled: false },
      announcement: { enabled: false }, maintenanceMode: { enabled: false },
      spotlight: { pinnedManga: [] }, updatedAt: "2026-01-01T00:00:00Z",
    } });
    if (url.pathname === "/api/sources") data = sources;
    else if (url.pathname.endsWith("/filters")) data = { genres: [{ id: "action", name: "Action" }], formats: [{ id: "manga", name: "Manga" }], statuses: [{ id: "ongoing", name: "Berjalan" }], sorts: url.pathname.includes("/mangadex/")
      ? [{ id: "followedCount", name: "Populer" }, { id: "latestUploadedChapter", name: "Terbaru" }, { id: "createdAt", name: "Terbaru Ditambahkan" }]
      : [{ id: "popular", name: "Populer" }, { id: "latest", name: "Terbaru" }] };
    else if (url.pathname === "/api/sources/search") {
      const id = url.searchParams.get("sources") ?? "";
      data = { resultsBySource: { [id]: url.searchParams.get("q") === "failure"
        ? { results: [], error: "Provider tidak dapat dijangkau" }
        : { results: [{ id: "result", title: `Quick ${id}`, coverUrl: "", contentRating: "safe", ...cardMetadataFixture }] } } };
    } else if (/\/api\/sources\/[^/]+\/(popular|latest|search)$/.test(url.pathname)) {
      const id = url.pathname.split("/")[3];
      data = { mangas: [{ id: "work", title: `Catalog ${id}`, coverUrl: "", contentRating: "safe", ...cardMetadataFixture }, { id: "long-work", title: longCardFixtureTitle, coverUrl: "", contentRating: "safe", ...cardMetadataFixture }], hasNextPage: false };
    } else if (url.pathname === "/api/search/intelligence") data = { semanticAvailable: false, scores: {}, catalogMatches: [] };
    else if (url.pathname === "/api/sources/nsfw-ids") data = [];
    else if (url.pathname === "/api/sources/health") data = {};
    else return route.continue();
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
  });
}

async function openCatalog(page: Page, extra = "") {
  await page.goto(`/library?source=komiku${extra}`);
  await expect(page.getByRole("heading", { name: "Catalog komiku", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0);
}

test.beforeEach(async ({ page }) => prepareDiscovery(page));

test("Jelajah single catalog, confined filters and profile-only mode samaran", async ({ page }) => {
  test.setTimeout(120_000);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await openCatalog(page);
    await page.getByRole("button", { name: "Tampilan kompak", exact: true }).click();
    const listCard = page.locator('[data-manga-card="list"]').filter({ has: page.getByRole("heading", { name: "Catalog komiku", exact: true }) });
    await expectListCardGeometry(listCard, true);
    const longCard = page.locator('[data-manga-card="list"]').filter({ has: page.getByRole("heading", { name: longCardFixtureTitle, exact: true }) });
    await expectListCardGeometry(longCard, true);
    await longCard.screenshot({ path: test.info().outputPath(`jelajah-list-${width}.png`), animations: "disabled" });
    await page.getByRole("button", { name: "Tampilan grid", exact: true }).click();
    await expect(page.getByRole("button", { name: "Radar pembaca", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pilihan pekan ini", exact: true })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Tampilan Jelajah" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Mode samaran", exact: true })).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Pencarian dan filter Jelajah" });
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.getByRole("button", { name: /Saring bacaan/i }).click();
    const drawer = width < 1024
      ? page.getByRole("dialog", { name: "Saring Bacaan", exact: true })
      : page.getByRole("region", { name: "Saring Bacaan", exact: true });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Action", exact: true })).toBeVisible();
    const apply = drawer.getByRole("button", { name: "Tampilkan Komik", exact: true });
    await expect(apply).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath("filter-" + width + ".png"), scale: "css" });
    await apply.click();
    if (width >= 1024) await page.keyboard.press("Escape");
    const trigger = width < 768
      ? page.getByRole("button", { name: "Buka menu akun", exact: true })
      : page.getByRole("button", { name: "Buka menu akun tamu", exact: true });
    await trigger.click();
    const toggle = width < 768
      ? page.getByRole("switch", { name: "Mode samaran", exact: true })
      : page.getByRole("menuitemcheckbox", { name: "Mode samaran", exact: true });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const toast = page.locator('[data-sonner-toast][data-type="info"]').filter({ hasText: "Mode samaran aktif" });
    await expect(toast).toBeVisible();
    const anatomy = await toast.evaluate(el => {
      const css = getComputedStyle(el);
      return { radius: css.borderRadius, stripe: css.borderLeftWidth, title: Boolean(el.querySelector("[data-title]")), description: Boolean(el.querySelector("[data-description]")) };
    });
    expect(anatomy).toEqual({ radius: "14px", stripe: "1px", title: true, description: true });
    await expect(toast).toHaveCSS("animation-duration", "3s");
    await page.screenshot({ path: test.info().outputPath("incognito-" + width + ".png"), scale: "css" });
    if (width === 390) {
      const beforeSwipe = page.url();
      await expect(toast).toHaveCSS("opacity", "1");
      await expect(toast).toHaveCSS("user-select", "none");
      const rect = await toast.boundingBox();
      if (!rect) throw new Error("Toast not rendered");
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await page.mouse.down();
      // Sonner's installed SWIPE_THRESHOLD is 45px (or velocity >0.11);
      // exercise a deterministic above-threshold real pointer gesture.
      const startY = rect.y + rect.height / 2;
      expect(startY).toBeGreaterThan(75);
      await page.mouse.move(rect.x + rect.width / 2, startY - 10);
      // Real pointer movement across paint frames lets Sonner commit its
      // directional lock; instantaneous batched moves do not model a swipe.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.mouse.move(rect.x + rect.width / 2, startY - 70, { steps: 8 });
      await expect.poll(() => toast.evaluate(el => Math.abs(parseFloat((el as HTMLElement).style.getPropertyValue("--swipe-amount-y"))))).toBeGreaterThanOrEqual(45);
      await page.mouse.up();
      await expect(toast).toHaveCount(0, { timeout: 2000 });
      expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
      expect(page.url()).toBe(beforeSwipe);
      await expect(toggle).toBeVisible();
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("Narrow search tools and the Jelajah compass fit without clipping", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 706 });
  await openCatalog(page);
  const stamp = page.locator("header:visible .thought-stamp");
  await expect(stamp).toBeInViewport({ ratio: 1 });
  const intact = await stamp.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const shadowSpace = 4;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const outer = parent.getBoundingClientRect();
      if (style.overflowY !== "visible" && rect.bottom + shadowSpace > outer.bottom) return false;
      if (style.overflowX !== "visible" && rect.right + shadowSpace > outer.right) return false;
    }
    return true;
  });
  expect(intact).toBe(true);
  const activeSource = page.getByRole("button", { name: /^Sumber Jelajah:/ });
  const sourceLabel = activeSource.locator("span").first();
  expect(await sourceLabel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("jelajah.png"), scale: "css" });
  await page.goto("/search");
  await expect(page.getByTestId("splash-screen")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Source A", exact: true })).toBeVisible();
  const toggle = page.getByRole("group", { name: "Tampilan daftar" });
  const filters = page.getByRole("button", { name: /Saring bacaan/i });
  await expect(filters).toBeInViewport({ ratio: 1 });
  const group = (await toggle.boundingBox())!;
  const button = (await filters.boundingBox())!;
  await page.screenshot({ path: test.info().outputPath("search.png"), scale: "css" });
  expect(Math.abs(group.y + group.height / 2 - button.y - button.height / 2)).toBeLessThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("Quick Search follows Jelajah after source switch and client navigation; Cari stays independent", async ({ page }) => {
  test.setTimeout(120_000);
  const navigationTimeout = 15_000;
  await openCatalog(page, "&page=3");
  await page.getByRole("button", { name: "Sumber Jelajah: Source A", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Source B", exact: true }).click();
  await expect(page).toHaveURL(/source=mangadex/, { timeout: navigationTimeout });
  await expect(page.getByText("Catalog mangadex", { exact: true }).first()).toBeVisible({ timeout: navigationTimeout });
  expect(new URL(page.url()).searchParams.has("page")).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/source=komiku&page=3/, { timeout: navigationTimeout });
  await expect(page.getByText("Catalog komiku", { exact: true }).first()).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/source=mangadex/, { timeout: navigationTimeout });
  await expect(page.getByText("Catalog mangadex", { exact: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Cari", exact: true }).click();
  await expect(page).toHaveURL(/\/search/, { timeout: navigationTimeout });
  await expect(page.getByRole("button", { name: "Source A", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Source B", exact: true })).toHaveAttribute("aria-pressed", "false");
  const trigger = page.getByRole("textbox", { name: "Cari komik" });
  await trigger.focus();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Pencarian cepat", exact: true });
  await expect(dialog).toBeVisible();
  await page.getByRole("combobox", { name: "Pencarian cepat di sumber Jelajah" }).fill("work");
  await expect(dialog.getByText("Quick mangadex", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Quick komiku", { exact: true })).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(dialog.locator('[cmdk-item][aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("button", { name: "Source A", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("provider failure stays distinct from empty results in Quick Search", async ({ page }) => {
  await openCatalog(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Pencarian cepat di sumber Jelajah" }).fill("failure");
  const dialog = page.getByRole("dialog", { name: "Pencarian cepat", exact: true });
  await expect(dialog.getByRole("status")).toContainText("Pencarian belum bisa dimuat. Coba lagi.");
  await expect(dialog.getByRole("button", { name: "Coba lagi", exact: true })).toBeVisible();
  await expect(dialog.getByText("Provider tidak dapat dijangkau", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Tidak ada hasil di sumber Jelajah ini.", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("Buka Cari", { exact: true })).toBeVisible();
});

test("notification dismissal leaves the profile menu open; a genuine outside tap closes it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  const beforeTap = page.url();
  const trigger = page.getByRole("button", { name: "Buka menu akun", exact: true });
  await trigger.click();
  const toggle = page.getByRole("switch", { name: "Mode samaran", exact: true });
  await toggle.click();
  const notice = page.locator("[data-sonner-toast]").filter({ hasText: "Mode samaran aktif" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Tutup notifikasi" }).click();
  await expect(notice).toHaveCount(0);
  await expect(toggle).toBeVisible();
  await page.getByRole("region", { name: "Pencarian dan filter Jelajah" }).click({ position: { x: 8, y: 8 } });
  await expect(toggle).toHaveCount(0);
  expect(page.url()).toBe(beforeTap);
});

test("Quick Search scroll remains reachable inside the keyboard-sized visual viewport", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  await page.route("**/api/sources/search?**", route => route.fulfill({ json: { data: { resultsBySource: { komiku: {
    results: Array.from({ length: 5 }, (_, index) => ({ id: "quick-" + index, title: "Quick result " + index, coverUrl: "", contentRating: "safe" })),
  } } } } }));
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Pencarian cepat", exact: true });
  await dialog.getByRole("combobox").fill("work");
  await expect(dialog.getByText("Quick result 4", { exact: true })).toBeAttached();
  // Resizing the real browser viewport exercises the same resize listener used
  // for the keyboard. Physical iOS keyboard appearance remains device QA.
  await page.setViewportSize({ width: 390, height: 300 });
  const list = dialog.locator("[cmdk-list]");
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight > 0)).toBe(true);
  await expect.poll(() => page.evaluate(() => document.body.hasAttribute("data-scroll-locked") || getComputedStyle(document.body).overflow === "hidden")).toBe(true);
  if (browserName === "webkit") {
    // Playwright mobile WebKit explicitly rejects mouse.wheel. Use supported
    // real keyboard input; retain the same scroll, geometry and lock assertions.
    for (let index = 0; index < 5; index++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await expect(dialog.getByRole("option", { name: /Buka Cari/ })).toHaveAttribute("aria-selected", "true");
  } else {
    await list.hover();
    await page.mouse.wheel(0, 500);
  }
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(dialog.getByText("Buka Cari", { exact: true })).toBeInViewport();
  const rect = (await dialog.boundingBox())!;
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height).toBeLessThanOrEqual(300);
  await page.screenshot({ path: test.info().outputPath("quick-search-keyboard-sized.png"), scale: "css" });
});

test("real above-threshold toast swipe preserves the active account menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  await page.getByRole("button", { name: "Buka menu akun", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Mode samaran", exact: true });
  await toggle.click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Mode samaran aktif" });
  await expect(toast).toHaveCSS("opacity", "1");
  const rect = (await toast.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  // Installed Sonner requires 45px displacement or velocity >0.11.
  // A deliberate 70px gesture does not rely on machine timing.
  expect(y).toBeGreaterThan(75);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 10);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.mouse.move(x, y - 70, { steps: 8 });
  await expect.poll(() => toast.evaluate(el => Math.abs(parseFloat((el as HTMLElement).style.getPropertyValue("--swipe-amount-y"))))).toBeGreaterThanOrEqual(45);
  await page.mouse.up();
  await expect(toast).toHaveCount(0, { timeout: 2000 });
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect(toggle).toBeVisible();
});

test("keyboard navigation scrolls all Quick Search options inside a short visual viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  await page.route("**/api/sources/search?**", route => route.fulfill({ json: { data: { resultsBySource: { komiku: {
    results: Array.from({ length: 5 }, (_, index) => ({ id: "keyboard-" + index, title: "Keyboard result " + index, coverUrl: "", contentRating: "safe" })),
  } } } } }));
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Pencarian cepat", exact: true });
  await dialog.getByRole("combobox").fill("work");
  await expect(dialog.getByText("Keyboard result 4", { exact: true })).toBeAttached();
  await page.setViewportSize({ width: 390, height: 300 });
  const list = dialog.locator("[cmdk-list]");
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight > 0)).toBe(true);
  await expect.poll(() => page.evaluate(() => document.body.hasAttribute("data-scroll-locked") || getComputedStyle(document.body).overflow === "hidden")).toBe(true);
  for (let index = 0; index < 5; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  const finalOption = dialog.getByRole("option", { name: /Buka Cari/ });
  await expect(finalOption).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(dialog.getByText("Buka Cari", { exact: true })).toBeInViewport();
  await expect.poll(() => finalOption.evaluate(el => {
    const item = el.getBoundingClientRect();
    const scroller = el.closest("[cmdk-list]")!.getBoundingClientRect();
    return item.top >= scroller.top - 1 && item.bottom <= scroller.bottom + 1;
  })).toBe(true);
  const rect = (await dialog.boundingBox())!;
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height).toBeLessThanOrEqual(300);
  await page.screenshot({ path: test.info().outputPath("quick-search-keyboard-navigation.png"), scale: "css" });
});

test("Search filter applies the dynamically loaded Manga facet to its source request", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/search", { waitUntil: "domcontentloaded" });
  const source = page.getByRole("button", { name: "Source A", exact: true });
  await expect(source).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });

  await page.getByRole("button", { name: /^Saring bacaan(\s*\(.*\))?$/i }).click();
  const drawer = page.getByRole("dialog", { name: "Saring Bacaan", exact: true });
  const mangaFacet = drawer.getByRole("button", { name: /^Manga(?:, disertakan)?$/ });
  await expect(mangaFacet).toBeVisible();
  await mangaFacet.click();
  await expect(mangaFacet).toHaveAttribute("aria-pressed", "true");

  const appliedSearch = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/sources/komiku/search" &&
      (url.searchParams.get("format[]") === "manga" || url.searchParams.get("format") === "manga");
  });
  const apply = drawer.getByRole("button", { name: "Tampilkan Komik", exact: true });
  await expect(apply).toBeInViewport({ ratio: 1 });
  await apply.click();
  await appliedSearch;
  await expect(drawer).toHaveCount(0);
});

for (const path of ["/library?source=komiku&genre=action", "/search?q=%23action"]) {
  test(`filtered empty page keeps next-page navigation in ${path}`, async ({ page }) => {
    await page.route("**/api/sources/komiku/search?**", async route => {
      const url = new URL(route.request().url());
      const first = url.searchParams.get("page") === "1";
      await route.fulfill({ contentType: "application/json", body: JSON.stringify({ data: {
        mangas: first ? [] : [{ id: "matching", title: "Matching action fixture", coverUrl: "", contentRating: "safe" }],
        hasNextPage: first,
      } }) });
    });
    await page.goto(path);
    if (path.startsWith("/library")) {
      await expect(page.getByText("Belum ada hasil di halaman ini", { exact: true })).toBeVisible({ timeout: 15000 });
      await expect(page.getByText("Masih ada halaman berikutnya.", { exact: true })).toBeVisible();
    } else {
      await expect(page.getByText("Belum ada hasil di halaman ini. Masih ada halaman berikutnya.", { exact: true })).toBeVisible({ timeout: 15000 });
    }
    const pager = page.getByRole("navigation", { name: "Paginasi" });
    const previous = pager.getByRole("button", { name: "Ke halaman sebelumnya" });
    const next = pager.getByRole("button", { name: "Ke halaman berikutnya" });
    await expect(previous).toHaveJSProperty("disabled", true);
    await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
    await next.click();
    await expect(page.getByText("Matching action fixture", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(pager.locator('[aria-current="page"]')).toHaveText("2");
    await expect(next).toHaveJSProperty("disabled", true);
    await previous.press("Enter");
    await expect(previous).toHaveJSProperty("disabled", true);
    await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
  });
}

test("active Jelajah uses snapshot facet counts and keeps exclusions through pagination and reset", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  let legacyFilterRequests = 0;
  const errors: string[] = [];
  page.on("request", (request) => {
    if (/^\/api\/sources\/[^/]+\/filters$/.test(new URL(request.url()).pathname)) legacyFilterRequests += 1;
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/site/config", (route) => route.fulfill({ json: { unifiedCatalogMode: "active" } }));
  await page.route("**/api/catalog/query?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const pageNumber = Number(params.get("page") ?? "1");
    const excluded = params.get("excludedGenres") === "action";
    return route.fulfill({ json: {
      mode: "active", enabled: true, available: true, snapshotId: "fixture-active-catalog",
      page: pageNumber, pageSize: 24, totalMatched: excluded ? 25 : 31,
      hasNextPage: pageNumber === 1, emptyReason: null, items: [],
      facets: { genres: [{ id: "action", label: "Action", count: 6 }, { id: "fantasy", label: "Fantasy", count: 0 }], formats: [], statuses: [] },
    } });
  });

  await page.goto("/library?source=komiku", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15_000 });
  const trigger = page.getByRole("button", { name: /^Saring bacaan(\s*\(.*\))?$/i });
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Saring Bacaan", exact: true });
  const action = drawer.getByRole("button", { name: /^Action \(6\)/ });
  await expect(action).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Fantasy (0)" })).toBeVisible();
  await action.focus();
  await action.press("Space");
  await expect(action).toHaveAttribute("aria-pressed", "true");
  await action.press("Space");
  await expect(action).toHaveAccessibleName("Action (6), dikecualikan");

  const changed = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/catalog/query" && url.searchParams.get("excludedGenres") === "action";
  });
  await drawer.getByRole("button", { name: "Tampilkan Komik" }).click();
  await changed;
  await expect(drawer).toHaveCount(0);
  const nextPage = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/catalog/query" && url.searchParams.get("page") === "2" && url.searchParams.get("excludedGenres") === "action";
  });
  await page.getByRole("button", { name: "Halaman berikutnya", exact: true }).click();
  await nextPage;
  await trigger.click();
  const excluded = drawer.getByRole("button", { name: "Action (6), dikecualikan" });
  await expect(excluded).toBeVisible();
  await drawer.getByRole("button", { name: "Reset filter" }).click();
  await expect(drawer.getByRole("button", { name: "Action (6)", exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has("page")).toBe(false);
  expect(legacyFilterRequests).toBe(0);
  expect(errors).toEqual([]);
});

test("native provider sorts settle without a render loop and reach the request", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/library?source=mangadex&sort=latest&page=3");
  await expect(page.getByText("Catalog mangadex", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("page")).toBe("3");
  await page.getByRole("button", { name: "Urutkan Jelajah: Terbaru", exact: true }).click();
  const request = page.waitForRequest(req => new URL(req.url()).pathname === "/api/sources/mangadex/search" && new URL(req.url()).searchParams.get("sort") === "createdAt");
  await page.getByRole("menuitemradio", { name: "Terbaru Ditambahkan", exact: true }).click();
  await request;
  await expect(page).toHaveURL(/sort=createdAt/);
  expect(new URL(page.url()).searchParams.has("page")).toBe(false);
  await expect(page.getByRole("button", { name: "Urutkan Jelajah: Terbaru Ditambahkan", exact: true })).toBeVisible();
  await expect(page.getByText("Catalog mangadex", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Yomirra mengalami kendala", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1366, height: 900 }, { width: 1920, height: 1080 }]) {
  test(`actual routes keep filters and centered Quick Search inside ${viewport.width}x${viewport.height}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await openCatalog(page);
    const desktop = viewport.width >= 1024;
    if (desktop) {
      await expect(page.getByRole("region", { name: "Saring Bacaan", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: /^Saring bacaan(\s*\(.*\))?$/i }).click();
      await expect(page.getByRole("region", { name: "Saring Bacaan", exact: true })).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } else {
      await page.getByRole("button", { name: /^Saring bacaan(\s*\(.*\))?$/i }).click();
      const filterDialog = page.getByRole("dialog", { name: "Saring Bacaan", exact: true });
      await expect(filterDialog.getByRole("button", { name: "Tampilkan Komik", exact: true })).toBeInViewport({ ratio: 1 });
      await filterDialog.getByRole("button", { name: "Tampilkan Komik", exact: true }).click({ force: true });
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Pencarian cepat", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "Pencarian cepat di sumber Jelajah" })).toBeFocused();
    await expect.poll(async () => {
      const rect = await dialog.boundingBox();
      return rect ? Math.abs(rect.x + rect.width / 2 - viewport.width / 2) : Infinity;
    }).toBeLessThan(2);
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
    await dialog.getByRole("combobox", { name: "Pencarian cepat di sumber Jelajah" }).press("Escape");
    await expect(dialog).toHaveCount(0);
    for (const path of ["/search", "/bookmark", "/settings"]) {
      // Isolate layout probes from document teardown/HMR. Client navigation and
      // Back/Forward are exercised by the first contract above.
      const routePage = await page.context().newPage();
      try {
        const hydrationErrors: string[] = [];
        routePage.on("pageerror", (error) => {
          if (/hydration|server rendered html/i.test(error.message)) hydrationErrors.push(error.message);
        });
        await prepareDiscovery(routePage);
        await routePage.setViewportSize(viewport);
        await routePage.goto(path, { waitUntil: "domcontentloaded" });
        if (path === "/search") await expect(routePage.getByRole("button", { name: "Source A", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
        else if (path === "/bookmark") await expect(routePage.getByRole("button", { name: "Sedang dibaca", exact: true })).toBeVisible({ timeout: 15_000 });
        else await expect(routePage.getByRole("heading", { name: "Pengaturan", exact: true })).toBeVisible({ timeout: 15_000 });
        await expect(routePage).toHaveURL(new RegExp(`${path}$`));
        await expect.poll(() => routePage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        if (path === "/search") {
          expect(hydrationErrors).toEqual([]);
          if (!desktop) {
            await routePage.getByRole("button", { name: /^Saring bacaan(\s*\(.*\))?$/i }).click();
            const filterDialog = routePage.getByRole("dialog", { name: "Saring Bacaan", exact: true });
            const apply = filterDialog.getByRole("button", { name: "Tampilkan Komik", exact: true });
            await expect(apply).toBeInViewport({ ratio: 1 });
            await apply.click();
            await expect(filterDialog).toHaveCount(0);
          }
        }
      } finally {
        await routePage.close();
      }
    }
  });
}

test("Jelajah refreshes only the visible query and keeps the filter sheet isolated", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.abort();
    if (url.pathname.startsWith("/api/sources/") &&
        !/^\/api\/sources\/(health|nsfw-ids|search|[^/]+\/(filters|popular|latest|search))$/.test(url.pathname)) {
      return route.fulfill({ json: { data: [] } });
    }
    return route.fallback();
  });
  await openCatalog(page);
  const path = page.url();
  let requests = 0;
  page.on("request", request => {
    if (/^\/api\/sources\/komiku\/(popular|latest|search)$/.test(new URL(request.url()).pathname)) requests++;
  });
  const title = page.getByRole("heading", { name: "Catalog komiku", exact: true });
  const pull = async (target: typeof title, x: number) => target.evaluate((element, x) => {
    for (const [type, y] of [["touchstart", 80], ["touchmove", 340], ["touchend", 340]] as const) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [{ clientX: x, clientY: y }] });
      element.dispatchEvent(event);
    }
  }, x);
  const trigger = page.getByRole("button", { name: /Saring bacaan/i });
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await pull(title, 12);
  if (page.viewportSize()!.width < 1024) {
    await trigger.click();
    const drawer = page.getByRole("dialog", { name: "Saring Bacaan" });
    await expect(drawer).toBeVisible();
    const apply = drawer.getByRole("button", { name: "Tampilkan Komik" });
    await expect(apply).toBeInViewport();
    await pull(apply, 130);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  expect(requests).toBe(0);
  await page.evaluate(() => window.scrollTo({top: 0, behavior: "instant"}));
  await pull(title, 130);
  await expect.poll(() => requests).toBe(1);
  await expect(page.getByText("Memuat ulang halaman…")).toHaveCount(0);
  await expect(title).toBeVisible();
  await expect(page).toHaveURL(path);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("catalog.png"), animations: "disabled" });
  expect(requests).toBe(1);
});
