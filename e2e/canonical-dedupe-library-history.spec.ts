import { test, expect, type Page } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";
import { getSourceCacheKey } from "../src/server/lib/cache/source-cache-key";
import { sourceRegistry } from "../src/shared/sources/source-registry";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";
import { selectDiscoverySources } from "../src/shared/sources/discovery-source-policy";

async function withReadingDetail(page: Page, baseURL: string | undefined, run: () => Promise<void>) {
  await withIsolatedRedis(baseURL, async seed => {
    // These are synthetic local fixtures, never fetch invented IDs from provider sites.
    const preferredLanguages = ["id", "en", "zz-HR"];
    const scope = sourceContentCacheScope({ preferredLanguages, dataSaver: true });
    await page.context().addCookies([
      { name: "yomirra-disabled-sources", value: encodeURIComponent("[]"), url: baseURL! },
      { name: "yomirra-source-languages", value: preferredLanguages.join(","), url: baseURL! },
      { name: "yomirra-data-saver", value: "true", url: baseURL! },
    ]);
    const source = sourceRegistry.find(item => item.id === "komiku")!;
    const key = (operation: string) => getSourceCacheKey(source, operation, `${scope}:work-b`);
    const expiresAt = Date.now() + 240_000;
    await seed(key("manga"), { expiresAt, data: { id: "work-b", title: "Canonical Demo Work", description: "Fixture detail lengkap", genres: ["Action"], coverUrl: "", format: "Manga", status: "ONGOING", contentRating: "safe", isNsfw: false } });
    const activeIds = selectDiscoverySources(sourceRegistry, []).filter(item => !item.isNsfw && !item.isDynamic).map(item => item.id).sort().join(",");
    await seed(`source:feed:unified:v1:${activeIds}:${scope}`, { expiresAt, data: { unifiedLatest: [], unifiedPopular: [] } });
    await seed(key("chapters"), { expiresAt, data: [{ id: "chapter-b", mangaId: "work-b", number: 1, title: "Chapter B", date: "2026-11-23", isLocked: false }] });
    await page.route("**/api/metadata/rating-batch", route => route.fulfill({ json: { data: {} } }));
    await page.route("**/api/sources/health**", route => route.fulfill({ json: { data: {} } }));
    await page.route("**/api/search/related**", route => route.fulfill({ json: { data: [] } }));
    await run();
  });
}


test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }, testInfo) => {
  await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [] } }));
  await page.route("**/api/sources/search?**", route => route.fulfill({ json: { data: { resultsBySource: {} } } }));
  await page.route("**/api/sources/nsfw-ids", (route) => route.fulfill({ json: { data: [] } }));
  await page.addInitScript(({ mergedOnly, disabled }) => {
    if (sessionStorage.getItem("canonical-library-fixture")) return;
    sessionStorage.setItem("canonical-library-fixture", "seeded");
    const now = "2026-11-23T12:00:00.000Z";
    const libraryItems = {
      "saved-a": {
        id: "saved-a", schemaVersion: 2, sourceId: "mangadex", mangaId: "work-a",
        primarySourceId: "mangadex", primaryMangaId: "work-a",
        title: "Canonical Demo Work", addedAt: now, updatedAt: now, isBookmarked: true,
        coverUrl: "/cover-demo-a.png", isNsfw: false,
        linkedSources: [{ sourceId: "komiku", mangaId: "work-b", matchConfidence: "CONFIRMED", addedAt: 100 }],
      },
      "saved-b": {
        id: "saved-b", schemaVersion: 2, sourceId: "komiku", mangaId: "work-b",
        title: "Canonical Demo Work", addedAt: now, updatedAt: now,
        coverUrl: "/cover-demo-b.png", isBookmarked: true, isNsfw: false,
      },
      "mangadex::unrelated-work": {
        id: "mangadex::unrelated-work", sourceId: "mangadex", mangaId: "unrelated-work",
        title: "Canonical Demo Work", addedAt: now, updatedAt: now,
        isBookmarked: true, isNsfw: false,
        linkedSources: [{ sourceId: "shinigami", mangaId: "legacy-work", matchConfidence: "CONFIRMED", addedAt: 100 }],
      },
    };
    const historyItems = {
      "history-a": {
        sourceId: "mangadex", mangaId: "work-a", mangaTitle: "Canonical Demo Work",
        chapterId: "chapter-a", chapterTitle: "Chapter A", readAt: 100,
        savedTitleId: "saved-a",
        pageIndex: 2, totalPages: 10, isNsfw: false,
      },
      "history-b": {
        sourceId: "komiku", mangaId: "work-b", mangaTitle: "Canonical Demo Work",
        chapterId: "chapter-b", chapterTitle: "Chapter B", readAt: 200,
        savedTitleId: "saved-a",
        pageIndex: 5, totalPages: 12, isNsfw: false,
      },
    };
    localStorage.setItem("yomirra-onboarding", JSON.stringify({
      state: { hasCompletedOnboarding: true, _hasHydrated: true }, version: 0,
    }));
    localStorage.setItem("yomirra-source-preferences", JSON.stringify({
      state: { disabledSources: disabled ? ["mangadex", "komiku"] : [], hiddenFromHomeSources: [] }, version: 2,
    }));
    localStorage.setItem("yomirra-library", JSON.stringify({
      state: { items: mergedOnly ? { "saved-a": libraryItems["saved-a"], "saved-b": libraryItems["saved-b"] } : libraryItems }, version: 1,
    }));
    localStorage.setItem("yomirra-history", JSON.stringify({
      state: { items: historyItems, _hasHydrated: true }, version: 2,
    }));
    localStorage.setItem("yomirra-settings", JSON.stringify({
      state: { hideNsfw: true, checkOnAppStart: false, preferredLanguages: ["id", "en", "zz-HR"], dataSaver: true, perTitleSourcePreferences: { "saved-a": "mangadex" } },
      version: 4,
    }));
  }, { mergedOnly: testInfo.title.startsWith("merged group hides merge CTA"), disabled: testInfo.title.startsWith("history with no available provider") || testInfo.title.startsWith("all-disabled history") });
});

test("history removal offers a compact Undo at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
  const options = page.getByRole("button", { name: "Opsi untuk Canonical Demo Work", exact: true });
  await expect(options).toBeVisible({ timeout: 15_000 });
  await options.click();
  await page.getByRole("menuitem", {name: "Kelola riwayat", exact:true}).click();
  await expect(page.getByRole("button", { name: "Hapus riwayat sumber ini", exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Hapus riwayat semua sumber (2)", exact: true }).click();

  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Riwayat akan dihapus" });
  const undo = toast.getByRole("button", { name: "Urungkan", exact: true });
  await expect(undo).toBeVisible();
  await expect(toast).toBeVisible();
  // WebKit intersection ratios round fractional device pixels. Check actual CSS geometry and pointer access instead.
  await expect.poll(async () => {
    const viewport = page.viewportSize()!;
    const boxes = await Promise.all([toast.boundingBox(), undo.boundingBox()]);
    return boxes.every(box => box && box.x >= 4 && box.y >= 4 &&
      box.x + box.width <= viewport.width - 4 && box.y + box.height <= viewport.height - 4);
  }).toBe(true);
  await expect.poll(() => undo.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
  await expect(toast).toHaveAttribute("data-y-position", "bottom");
  await expect(toast).toHaveCSS("opacity", "1");
  await expect(toast.getByRole("button", { name: "Tutup notifikasi" })).toHaveCount(0);
  const dock = page.getByRole("navigation", { name: "Navigasi utama" });
  await expect.poll(async () => {
    const [toastBox, dockBox] = await Promise.all([toast.boundingBox(), dock.boundingBox()]);
    return Boolean(toastBox && dockBox && toastBox.y + toastBox.height <= dockBox.y - 4);
  }).toBe(true);
  await page.screenshot({ path: test.info().outputPath("undo-320.png"), scale: "css" });
  await expect(toast.locator("[data-description]")).toHaveText("Progres ikut dihapus.");
  expect((await toast.boundingBox())?.height).toBeLessThanOrEqual(104);
  await expect(options).toHaveCount(0);
  await undo.click();
  await expect(options).toBeVisible();
});

test("verified Library works dedupe while unrelated same-title work remains separate", async ({ page }) => {
  await page.goto("/bookmark?tab=collection", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15000 });
  await expect(page.getByRole("main")).toBeVisible();

  // The two CONFIRMED bindings share one card. Matching titles alone never merge.
  const catalogLinks = page.locator('a[href^="/catalog/saved/"]');
  await expect(catalogLinks).toHaveCount(2, { timeout: 15000 });

  await page.locator('a[href="/catalog/saved/saved-a"]').click();
  await expect(page).toHaveURL(/\/catalog\/saved\/saved-a/, { timeout: 30000 });
  await expect(page.getByRole("heading", { name: "Canonical Demo Work" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lanjut baca" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pilih sumber" })).toBeVisible();
});

test("encoded Library links open the saved detail for current and previously linked IDs", async ({ page }) => {
  const currentHref = "/catalog/saved/mangadex%3A%3Aunrelated-work";
  await page.goto("/bookmark?tab=collection", { waitUntil: "domcontentloaded" });
  await page.locator(`a[href="${currentHref}"]`).click({ timeout: 15000 });
  await expect(page).toHaveURL(currentHref, { timeout: 30000 });
  await expect(page.getByRole("heading", { name: "Canonical Demo Work" })).toBeVisible();
  await page.getByRole("button", { name: "Kembali", exact: true }).click();
  await expect(page).toHaveURL("/bookmark?tab=collection");

  await page.goto("/catalog/saved/shinigami%3A%3Alegacy-work", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Canonical Demo Work" })).toBeVisible({ timeout: 15000 });
  await page.getByRole("button", { name: "Pilih sumber" }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Shinigami" })).toHaveAttribute("href", /legacy-work\?returnTo=/);
  await expect(page.getByRole("dialog").getByRole("button", { name: "MangaDex" })).toHaveAttribute("aria-current", "true");
});

test("a saved title survives an inactive source and remembers an explicitly added alternative", async ({ page }) => {
  const savedId = "komiku::retired-work";
  const title = "Komik Uji Pemulihan Sumber";
  await page.addInitScript(({ savedId, title }) => {
    if (!sessionStorage.getItem("seed-source-recovery")) return;
    sessionStorage.removeItem("seed-source-recovery");
    const timestamp = "2026-11-23T12:00:00.000Z";
    localStorage.setItem("yomirra-library", JSON.stringify({
      state: { items: { [savedId]: {
        id: savedId, schemaVersion: 2, sourceId: "komiku", mangaId: "retired-work",
        primarySourceId: "komiku", primaryMangaId: "retired-work", title,
        isBookmarked: true, isNsfw: false, addedAt: timestamp, updatedAt: timestamp,
      } } }, version: 1,
    }));
    localStorage.setItem("yomirra-source-preferences", JSON.stringify({
      state: { disabledSources: ["komiku"], hiddenFromHomeSources: [] }, version: 2,
    }));
    const settings = JSON.parse(localStorage.getItem("yomirra-settings")!);
    settings.state.perTitleSourcePreferences[savedId] = "komiku";
    localStorage.setItem("yomirra-settings", JSON.stringify(settings));
  }, { savedId, title });
  await page.route("**/api/library/mappings", route => route.fulfill({ json: { data: [
    { sourceId: "komiku", mangaId: "retired-work", canonicalId: "fixture:work" },
    { sourceId: "mangadex", mangaId: "recovered-work", canonicalId: "fixture:work" },
  ] } }));

  await page.goto("/bookmark?tab=collection", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15000 });
  await page.evaluate(() => sessionStorage.setItem("seed-source-recovery", "yes"));
  await page.reload({ waitUntil: "domcontentloaded" });

  const savedLink = page.getByRole("link", { name: `Lihat katalog ${title}` });
  await expect(savedLink).toBeVisible({ timeout: 15000 });
  await expect(savedLink.getByText("Sumber belum tersedia", { exact: true })).toBeVisible();
  await expect(savedLink.getByText("Sumber Nonaktif", { exact: true })).toHaveCount(0);
  await savedLink.click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", {name: /Pilih sumber/}).click();
  const dialog = page.getByRole("dialog", {name: "Pilih sumber"});
  const option = dialog.getByRole("link", {name: "MangaDex"});
  await expect(option).toHaveAttribute("href", /recovered-work\?returnTo=/);
  await option.click();
  await expect(page).toHaveURL(url => url.pathname === "/manga/mangadex/recovered-work" && url.searchParams.get("returnTo") === "/catalog/saved/komiku%3A%3Aretired-work");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-library")!).state.items)).toEqual(
    expect.objectContaining({ [savedId]: expect.objectContaining({ linkedSources: expect.arrayContaining([expect.objectContaining({mangaId: "recovered-work"})]) }) }));
  await page.goto("/bookmark?tab=collection");
  await expect(savedLink).toHaveCount(1);
  await expect(savedLink.getByText("Sumber belum tersedia", {exact: true})).toHaveCount(0);
});

test("History cover opens full source detail but Lanjut honors the last cursor", async ({ page, baseURL }) => {
  await withReadingDetail(page, baseURL, async () => {
    await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByRole("main")).toBeVisible();

    // Both source sessions remain in the local store but appear as one card.
    await expect(page.getByText("1 bacaan aktif")).toBeVisible({ timeout: 15000 });
    const cover = page.getByRole("link", { name: "Buka detail komik Canonical Demo Work" });
    await expect(cover).toBeVisible();
    await expect(cover).toHaveAttribute("href", /\/manga\/komiku\/work-b\?/);
    await page.getByRole("button", { name: "Opsi untuk Canonical Demo Work" }).click();
    await expect(page.getByRole("menuitem", { name: "Pilih sumber", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await cover.click();
    await expect(page).toHaveURL(/\/manga\/komiku\/work-b/);
    await expect(page.getByRole("heading", { name: "Canonical Demo Work" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Pilih sumber/ })).toBeVisible();

    await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
    await expect(page.getByText("1 bacaan aktif")).toBeVisible({ timeout: 15000 });
    const resume = page.getByRole("link", { name: "Lanjut baca Canonical Demo Work" });
    await expect(resume).toHaveAttribute("href", /\/manga\/komiku\/work-b\/read\/chapter-b/);
  });
});


test("Home dedupes history, opens full detail, and restores the shelf position", async ({ page, baseURL }) => {
  await withReadingDetail(page, baseURL, async () => {
    await page.setViewportSize({ width: 390, height: 568 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15000 });
    // Extend the local history without touching any provider. Reload hydrates five cards;
    // only the seeded work-b will be opened.
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem("yomirra-history")!);
      for (let index = 0; index < 4; index++) {
        state.state.items[`local-fixture-${index}`] = {
          sourceId: "komiku", mangaId: `local-fixture-${index}`, mangaTitle: `Fixture ${index}`,
          chapterId: "one", chapterTitle: "Chapter 1", readAt: 1000 + index,
          pageIndex: 1, totalPages: 10, coverUrl: "/cover-demo-b.png", isNsfw: false,
        };
      }
      localStorage.setItem("yomirra-history", JSON.stringify(state));
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    const shelf = page.locator("#continue-reading-section");
    await expect(shelf).toBeVisible({ timeout: 15000 });
    await expect(shelf.getByRole("heading", { name: "Canonical Demo Work" })).toHaveCount(1);
    const catalog = shelf.getByRole("link", { name: "Buka detail komik Canonical Demo Work" });
    await expect(catalog).toHaveAttribute("href", /\/manga\/komiku\/work-b\?/);
    await shelf.getByRole("button", { name: "Opsi untuk Canonical Demo Work" }).click();
    await expect(page.getByRole("menuitem", { name: "Pilih sumber", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const resume = shelf.getByRole("link", { name: "Lanjut baca Canonical Demo Work" });
    await expect(resume).toHaveAttribute("href", /\/manga\/komiku\/work-b\/read\/chapter-b/);
    const rail = shelf.locator("[data-home-reading-rail]");
    await catalog.scrollIntoViewIfNeeded();
    await expect.poll(() => rail.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    // Position the actual link in the usable viewport, rather than assuming a
    // fixed page offset leaves its center clickable in both mobile engines.
    await expect(page.getByRole("menu")).toHaveCount(0);
    await catalog.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const centeredTop = window.scrollY + rect.top + rect.height / 2 - window.innerHeight / 2;
      window.scrollTo({ top: Math.max(20, centeredTop), behavior: "instant" });
    });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(20);
    const pointerTarget = () => catalog.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const railRect = element.closest("[data-home-reading-rail]")!.getBoundingClientRect();
      const left = Math.max(0, rect.left, railRect.left);
      const right = Math.min(window.innerWidth, rect.right, railRect.right);
      const top = Math.max(0, rect.top);
      const bottom = Math.min(window.innerHeight, rect.bottom);
      if (right <= left || bottom <= top) return null;
      for (const fy of [0.5, 0.25, 0.75, 0.1, 0.9]) {
        for (const fx of [0.5, 0.25, 0.75]) {
          const x = left + (right - left) * fx;
          const y = top + (bottom - top) * fy;
          if (element.contains(document.elementFromPoint(x, y))) return { x, y };
        }
      }
      return null;
    });
    await expect.poll(async () => (await pointerTarget()) !== null).toBe(true);
    const previous = await rail.evaluate(element => ({ left: element.scrollLeft, top: window.scrollY }));
    expect(previous.top).toBeGreaterThanOrEqual(20);
    expect(previous.left).toBeGreaterThan(0);
    const capturedSnapshots: Array<{ left: number; top: number }> = [];
    page.on("console", message => {
      const messageText = message.text();
      if (messageText.startsWith("[home-return]")) console.log(messageText);
      if (messageText.startsWith("[home-return] captured ")) {
        capturedSnapshots.push(JSON.parse(messageText.slice("[home-return] captured ".length)));
      }
    });
    await page.evaluate(() => {
      const replace = window.history.replaceState.bind(window.history);
      window.history.replaceState = (...args: Parameters<History["replaceState"]>) => {
        const saved = args[0]?.yomirraHomeReadingScroll;
        if (saved) console.log("[home-return] captured " + JSON.stringify({ left: saved.left, top: saved.top }));
        replace(...args);
      };
    });
    console.log("[home-return] before click " + JSON.stringify(previous));
    // A real pointer click, hit-tested immediately before input, with no auto-scroll.
    const target = await pointerTarget();
    expect(target).not.toBeNull();
    await page.mouse.click(target!.x, target!.y);
    await expect(page.getByRole("heading", { name: "Canonical Demo Work" })).toBeVisible();
    await expect.poll(() => capturedSnapshots.length).toBeGreaterThan(0);
    const captured = capturedSnapshots.at(-1)!;
    expect(captured.top).toBeGreaterThan(0);
    expect(captured.left).toBeGreaterThan(0);
    expect(Math.abs(captured.top - previous.top)).toBeLessThanOrEqual(2);
    expect(Math.abs(captured.left - previous.left)).toBeLessThanOrEqual(2);
    await page.getByRole("button", { name: "Kembali", exact: true }).click();
    await expect(page).toHaveURL("/");
    await expect(catalog).toBeVisible();
    await expect.poll(() => rail.evaluate((element, left) => Math.abs(element.scrollLeft - left), previous.left)).toBeLessThanOrEqual(2);
    try {
      await expect.poll(() => page.evaluate(top => Math.abs(window.scrollY - top), captured.top)).toBeLessThanOrEqual(2);
      await expect.poll(() => page.evaluate(top => Math.abs(window.scrollY - top), previous.top)).toBeLessThanOrEqual(2);
    } finally {
      console.log("[home-return] restored " + JSON.stringify(await rail.evaluate(element => ({ left: element.scrollLeft, top: window.scrollY }))));
    }
  });
});

test("merged group hides merge CTA without eligible duplicates and renders opaque bottom sheet over 60% scrim", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "Opsi untuk Canonical Demo Work", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Pilih sumber", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Kelola riwayat", exact: true }).click();
  await expect(page.getByRole("button", { name: "Gabungkan judul", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Kelola sumber", exact: true }).click();

  const overlay = page.locator(".work-identity-sheet-overlay");
  const sheet = page.locator(".work-identity-sheet");
  await expect(overlay).toBeVisible();
  await expect(sheet).toBeVisible();

  const parseAlpha = (bg: string) => {
    const slash = bg.match(/\/\s*([0-9.]+)\s*\)/);
    if (slash) return Number(slash[1]);
    const rgba = bg.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/);
    if (rgba) return Number(rgba[1]);
    return 1;
  };
  const overlayAlpha = parseAlpha(await overlay.evaluate((el) => getComputedStyle(el).backgroundColor));
  expect(overlayAlpha).toBeCloseTo(0.6, 2);

  const sheetAlpha = parseAlpha(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor));
  expect(sheetAlpha).toBe(1);

  const box = (await sheet.boundingBox())!;
  expect(Math.abs(box.y + box.height - 844)).toBeLessThanOrEqual(2);
});

test("history with no available provider does not expose a detail menu", async ({ page }) => {
  await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15_000 });
  // Production hides all-disabled history before rendering ReadingTab.
  // The rendered-legacy-card fallback is separately covered by ReadingTab's
  // disabled-provider unit test (menu label and exact canonical href).
  await expect(page.getByRole("heading", { name: "Belum ada bacaan", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Opsi untuk Canonical Demo Work", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Tersimpan/ }).click();
  await expect(page.locator('a[href="/catalog/saved/saved-a"]')).toBeVisible();
});

test("all-disabled history is not surfaced but saved work retains its recovery route", async ({ page }) => {
  await page.goto("/bookmark", { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Belum ada bacaan", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Opsi untuk Canonical Demo Work", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Tersimpan/ }).click();
  await expect(page.locator('a[href="/catalog/saved/saved-a"]')).toBeVisible();
});


test("reading-first source dialog is explicit, keyboard accessible and restores focus", async ({page, baseURL}) => {
  await withReadingDetail(page, baseURL, async () => {
    await page.goto("/bookmark", {waitUntil: "domcontentloaded"});
    const menu = page.getByRole("button", {name: "Opsi untuk Canonical Demo Work"});
    await expect(menu).toBeVisible({timeout: 30000});
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("article a button, article button a, article a a")).toHaveCount(0);
    await expect(page.getByRole("link", {name: /Lanjut baca Canonical/})).toHaveAttribute("href", /komiku\/work-b\/read\/chapter-b/);
    await menu.click();
    await expect(page.getByRole("menuitem", {name: "Pilih sumber"})).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("link", {name:"Buka detail komik Canonical Demo Work"}).click();
    const sourceTrigger = page.getByRole("button", {name:/Pilih sumber, Komiku/});
    await sourceTrigger.click();
    const dialog = page.getByRole("dialog", {name: "Pilih sumber"});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", {name: "MangaDex", exact: true})).toHaveAttribute("href", /mangadex\/work-a/);
    await expect(dialog.getByRole("button", {name: "Komiku", exact: true})).toHaveAttribute("aria-current","true");
    await expect(dialog.locator("[aria-current=true]")).toHaveCount(1);
    await expect(dialog).not.toContainText(/Terverifikasi|Kualitas sumber|Gabungkan/);
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({animations: "disabled", path: test.info().outputPath("reading-dialog.png")});
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(sourceTrigger).toBeFocused();
    await expect(page).toHaveURL(/\/manga\/komiku\/work-b/);
  });
});
