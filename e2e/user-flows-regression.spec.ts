import { test, expect, type Page } from "./fixtures";
import { openHomeWithFeed } from "./home-feed";
import { expectListCardGeometry } from "./card-layout-fixture";

test.beforeEach(async ({ page }) => {
  // Keep onboarding setup separate from each scenario's reading history.
  await page.addInitScript(() => {
    try {
      localStorage.setItem(
        "yomirra-onboarding",
        JSON.stringify({ state: { hasCompletedOnboarding: true, _hasHydrated: true }, version: 0 })
      );
    } catch {}
  });
});

async function waitForAppReady(page: Page) {
  // Wait for splash screen to detach completely so z-[9999] overlay is gone
  await page
    .locator('[data-testid="splash-screen"]')
    .waitFor({ state: "detached", timeout: 15000 })
    .catch(() => {});
  await page.waitForSelector("main", { timeout: 10000 });
  await page.waitForTimeout(500);
}

test.describe("Yomirra Interactive User Flows & Behavior Regression", () => {
  test("spotlight matches reference hierarchy and autoplays without losing manual control", async ({page,baseURL})=>{
    test.skip(process.env.E2E_PRODUCTION_BUILD!=="1"||!(process.env.CI==="true"||process.env.E2E_ISOLATED_REDIS==="1")||!process.env.REDIS_URL,"Requires isolated seeded catalog fixture");
    test.setTimeout(90000);
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.setViewportSize({width:390,height:844});
    await openHomeWithFeed(page,baseURL);
    await waitForAppReady(page);
    const carousel=page.getByTestId("spotlight-carousel");
    await carousel.scrollIntoViewIfNeeded();
    await expect(page.getByRole("link",{name:"Lihat semua komik populer"})).toHaveAttribute("href","/popular");
    const pause=carousel.getByRole("button",{name:"Jeda sorotan"});
    await pause.focus();
    await pause.press("Enter");
    await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
    for(const width of [320,390,768,1440]){
      await page.setViewportSize({width,height:844});
      const slide=carousel.getByTestId("editorial-spotlight-slide");
      await expect(slide.locator('[data-spotlight-slot="identity"]')).toContainText("Manhwa");
      await expect(slide.locator('[data-spotlight-slot="genres"]')).toContainText("Martial Arts");
      await expect.poll(()=>slide.locator('[data-spotlight-slot="genres"]').evaluate(node=>{const s=getComputedStyle(node);return {scroll:s.overflowX==="auto",singleRow:node.scrollHeight<=node.clientHeight+1,bounded:node.clientHeight<=40};})).toEqual({scroll:true,singleRow:true,bounded:true});
      await expect.poll(()=>slide.evaluate(node=>{
        const cover=node.querySelector('[data-spotlight-slot="cover"]')!.getBoundingClientRect();
        const facts=node.querySelector('[data-spotlight-slot="metadata"]')!.getBoundingClientRect();
        const identity=node.querySelector('[data-spotlight-slot="identity"]')!.getBoundingClientRect();
        const title=node.querySelector('h2')!.getBoundingClientRect();
        const synopsis=node.querySelector<HTMLElement>('[data-spotlight-slot="synopsis"]')!;
        const action=node.querySelector('[data-spotlight-slot="action"] a')!.getBoundingClientRect();
        const dots=node.closest('article')!.querySelector('[aria-label="Pilih sorotan"]')!;
        const buttons=Array.from(dots.querySelectorAll('button[aria-label^="Sorotan "]')).map(b=>b.getBoundingClientRect());
        const inset=cover.top-node.getBoundingClientRect().top;
        const target=Math.min(48,Math.max(32,node.getBoundingClientRect().width*0.14));
        return {balancedInset:Math.abs(inset-target)<=2,coverLeft:cover.right<=facts.left+1,identityBelow:cover.bottom<=identity.top+1&&identity.right<=facts.left+1,aligned:Math.abs(cover.top-title.top)<=2,order:title.bottom<=facts.top+1&&facts.bottom<=synopsis.getBoundingClientRect().top+1&&synopsis.getBoundingClientRect().bottom<=action.top+1,synopsisFits:synopsis.clientHeight<=3*parseFloat(getComputedStyle(synopsis).lineHeight)+1,actionTap:action.height>=44,dotsFit:dots.scrollWidth<=dots.clientWidth+1&&Math.max(...buttons.map(b=>b.top))-Math.min(...buttons.map(b=>b.top))<=1,documentFits:document.documentElement.scrollWidth<=document.documentElement.clientWidth+1};
      })).toEqual({balancedInset:true,coverLeft:true,identityBelow:true,aligned:true,order:true,synopsisFits:true,actionTap:true,dotsFit:true,documentFits:true});
      await carousel.screenshot({path:test.info().outputPath(`spotlight-${width}.png`),animations:"disabled"});
    }
    await page.setViewportSize({width:390,height:844});
    await carousel.scrollIntoViewIfNeeded();
    const current=()=>carousel.locator('button[aria-current="true"]').getAttribute('aria-label');
    const original=await current();
    await carousel.getByRole("button",{name:"Putar sorotan"}).focus();
    await carousel.getByRole("button",{name:"Putar sorotan"}).press("Enter");
    await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
    await page.mouse.move(0,0);
    await expect.poll(current,{timeout:9000}).not.toBe(original);
    await carousel.hover();
    const held=await current();
    await page.waitForTimeout(5300);
    expect(await current()).toBe(held);
  });

  test("mobile grid keeps natural card heights, order and dock anchor", async ({ page, baseURL }) => {
    test.skip(process.env.E2E_PRODUCTION_BUILD !== "1" || !(process.env.CI === "true" || process.env.E2E_ISOLATED_REDIS === "1") || !process.env.REDIS_URL, "Requires isolated seeded catalog fixture");
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openHomeWithFeed(page, baseURL);
    await waitForAppReady(page);
    const recent = page.locator("#recently-updated-section");
    await recent.getByRole("button", { name: "Tampilan grid" }).click();
    const grid = recent.locator(".manga-flow-grid");
    await expect(grid).toHaveAttribute("data-manga-flow", "");
    const order = await grid.locator("article").evaluateAll(nodes => nodes.map(node => node.querySelector("h3")?.textContent));
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => grid.evaluate(node => {
        const cards = Array.from(node.querySelectorAll<HTMLElement>("article"));
        const r = cards.map(card => card.getBoundingClientRect());
        const firstTitle = cards[0]?.querySelector("h3");
        const firstTitleStyle = firstTitle && getComputedStyle(firstTitle);
        return {
          naturalTitle: !!firstTitle && !!firstTitleStyle && firstTitle.getBoundingClientRect().height <= 2 * parseFloat(firstTitleStyle.lineHeight) + 1,
          upwardFlow: r.length >= 4 && r[2].top < Math.max(r[0].bottom, r[1].bottom) + 20,
          noOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
        };
      })).toEqual({ naturalTitle: true, upwardFlow: true, noOverflow: true });
      expect(await grid.locator("article").evaluateAll(nodes => nodes.map(node => node.querySelector("h3")?.textContent))).toEqual(order);
      await page.evaluate(() => window.scrollBy(0, 360));
      await expect.poll(() => page.getByRole("navigation", { name: "Navigasi utama" }).evaluate(nav => Math.abs(nav.getBoundingClientRect().bottom - window.innerHeight) <= 2)).toBe(true);
      await recent.screenshot({ path: test.info().outputPath(`mobile-flow-${width}.png`), animations: "disabled" });
    }
  });

  test("1. First-time reader state: renders zero-history guidance without layout breaks", async ({ page, baseURL }) => {
    test.setTimeout(90_000);
    // Clear history to simulate first-time reader
    await page.addInitScript(() => {
      try {
        localStorage.removeItem("yomirra-history");
        localStorage.removeItem("yomirra-library");
      } catch {}
    });

    await openHomeWithFeed(page, baseURL);
    await waitForAppReady(page);

    const main = page.locator("main");
    await expect(main).toBeVisible();
    await expect(page.getByText("Bacaanmu dimulai di sini")).toBeVisible();
    await expect(page.locator("#continue-reading-section")).toHaveCount(0);
    await expect(page.locator("#spotlight-section")).toBeVisible();
    const guidance = page.getByRole("complementary", { name: "Info Library" });
    await expect(guidance).toBeVisible();
    await expect(guidance.getByRole("link", { name: /Buka Library/ })).toHaveAttribute("href", "/bookmark");
    await expect(page.getByRole("button", { name: /Cari komik \(Tekan (Ctrl\+K|⌘K)\)/ })).toBeVisible();

    const hasOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(hasOverflow).toBe(false);

    const recent = page.locator("#recently-updated-section");
    await expect(recent).toBeVisible();
    const heading = recent.getByRole("heading", { name: "Baru diperbarui", exact: true });
    await recent.getByRole("button", { name: "Tampilan kompak" }).click();
    const card = recent.locator('[data-manga-card="list"]').first();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const spotlightGrid = page.locator(".home-spotlight-grid");
      await expect.poll(() => spotlightGrid.evaluate((node, desktop) => {
        const panel = node.querySelector('[aria-label^="Sorotan komik:"]');
        const leaderboard = node.children[1];
        if (!panel || !leaderboard) return false;
        const a = panel.getBoundingClientRect();
        const b = leaderboard.getBoundingClientRect();
        return desktop
          ? Math.abs(a.top - b.top) <= 2 && Math.abs(a.bottom - b.bottom) <= 2 && a.right <= b.left
          : a.bottom <= b.top && Math.abs(a.left - b.left) <= 2;
      }, width >= 1024)).toBe(true);
      await expect.poll(() => heading.evaluate(el => {
        const text = el.querySelector("span");
        const actions = el.nextElementSibling;
        if (!text || !actions) return false;
        const targets = Array.from(actions.querySelectorAll("button, a")).map(item => item.getBoundingClientRect());
        return el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1
          && text.getBoundingClientRect().right <= actions.getBoundingClientRect().left
          && targets.length === 3 && targets.every(target => target.width >= 44 && target.height >= 44);
      })).toBe(true);
      await expectListCardGeometry(card, true);
      await heading.locator("..").screenshot({ path: test.info().outputPath(`home-heading-${width}.png`), animations: "disabled" });
      await card.screenshot({ path: test.info().outputPath(`home-list-${width}.png`), animations: "disabled" });
      await recent.getByRole("button", { name: "Tampilan grid" }).click();
      const grid = recent.locator('[data-manga-card="grid"]').first();
      await expect(grid.locator('[data-card-slot="release-time"]')).toHaveAttribute("aria-label", /^(?:23 jam|1 hari) lalu$/);
      await expect(grid.locator('[data-card-slot="chapter-rating"]')).toContainText("8.6");
      await grid.screenshot({ path: test.info().outputPath(`home-grid-${width}.png`), animations: "disabled" });
      await recent.getByRole("button", { name: "Tampilan kompak" }).click();
    }
  });

  test("switching listing layout rapidly keeps the active control and calm mode stable", async ({ page, baseURL }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openHomeWithFeed(page, baseURL);
    await waitForAppReady(page);
    const recent = page.locator("#recently-updated-section");
    const grid = recent.getByRole("button", { name: "Tampilan grid" });
    const list = recent.getByRole("button", { name: "Tampilan kompak" });
    await grid.click();
    await expect(grid).toHaveAttribute("aria-pressed", "true");
    await recent.evaluate(el => {
      const grid = el.querySelector<HTMLButtonElement>('button[aria-label="Tampilan grid"]')!;
      const list = el.querySelector<HTMLButtonElement>('button[aria-label="Tampilan kompak"]')!;
      for (const button of [list, grid, list, grid, list]) { button.focus(); button.click(); }
    });
    await expect(list).toHaveAttribute("aria-pressed", "true");
    await expect(list).toBeFocused();
    await expect(recent.locator('[data-manga-card="list"]').first()).toBeVisible();
    await expect.poll(() => recent.evaluate(el => Array.from(el.querySelectorAll('[data-manga-card]')).every(card => card.getAnimations().length <= 1))).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await grid.click();
    await expect(grid).toHaveAttribute("aria-pressed", "true");
    await expect(recent.locator('[data-manga-card="grid"]').first()).toBeVisible();
    await expect.poll(() => recent.evaluate(el => Array.from(el.querySelectorAll('[data-manga-card]')).every(card => card.getAnimations().length === 0))).toBe(true);
  });

  test("2. Returning reader state: displays continue reading card with latest cursor, not highest milestone", async ({ page, baseURL }) => {
    // This fixture uses a safe title from a provider now disabled by default.
    // Opt in for this test only; do not change user defaults.
    await page.context().addCookies([{
      name: "yomirra-disabled-sources",
      value: encodeURIComponent("[]"),
      url: process.env.BASE_URL || "http://localhost:3000",
    }]);
    // Seed a real HistoryItem shape and explicit settings to isolate the history UI.
    await page.addInitScript(() => {
      localStorage.setItem("yomirra-source-preferences", JSON.stringify({
        state: { disabledSources: [], hiddenFromHomeSources: [] },
        version: 2,
      }));
      localStorage.setItem("yomirra-settings", JSON.stringify({
        state: { hideNsfw: false }, version: 2,
      }));
      localStorage.setItem("yomirra-history", JSON.stringify({
        state: {
          items: {
            "komiku::solo-leveling::ch-100": {
              sourceId: "komiku",
              mangaId: "solo-leveling",
              mangaTitle: "Solo Leveling",
              chapterId: "ch-100",
              chapterTitle: "Chapter 100",
              chapterNumber: 100,
              readAt: Date.now() - 10_000,
              progressPercent: 48,
              pageIndex: 12,
              totalPages: 25,
              isNsfw: false,
            },
            "komiku::solo-leveling::ch-12": {
              sourceId: "komiku",
              mangaId: "solo-leveling",
              mangaTitle: "Solo Leveling",
              chapterId: "ch-12",
              chapterTitle: "Chapter 12",
              chapterNumber: 12,
              readAt: Date.now(),
              progressPercent: 20,
              pageIndex: 5,
              totalPages: 25,
              isNsfw: false,
            },
          },
          _hasHydrated: true,
        },
        version: 2,
      }));
    });

    await openHomeWithFeed(page, baseURL);
    await waitForAppReady(page);

    await expect(page.getByText("Lanjut lagi di Yomirra")).toBeVisible();
    const shelf = page.locator("#continue-reading-section");
    await expect(shelf).toBeVisible();
    await expect(shelf.getByRole("heading", { name: "Solo Leveling", exact: true })).toBeVisible();
    await expect(shelf.getByText("Chapter 12")).toBeVisible();
    await expect(shelf.getByText("Chapter 100")).toHaveCount(0);
    const continueLink = shelf.getByRole("link", { name: "Lanjut baca Solo Leveling, Chapter 12", exact: true });
    await expect(continueLink).toBeVisible();
    await expect(continueLink).toHaveAttribute("href", /\/manga\/komiku\/solo-leveling\/read\/ch-12(?:\?|$)/);
    await expect(page.getByRole("complementary", { name: "Info Library" })).toHaveCount(0);
    await expect(page.locator("#spotlight-section")).toBeVisible();

    const order = await page.evaluate(() => {
      const shelf = document.querySelector("#continue-reading-section");
      const spotlight = document.querySelector("#spotlight-section");
      if (!shelf || !spotlight) return null;
      return Boolean(shelf.compareDocumentPosition(spotlight) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
  });

  test("3. Command palette search opens and closes", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForAppReady(page);
    await page.waitForTimeout(1000);

    // Trigger command palette via search trigger button or shortcut
    const heroSearchBtn = page.locator("#home-hero-search");
    await heroSearchBtn.waitFor({ state: "visible", timeout: 10000 });
    await heroSearchBtn.click();

    // Wait for command palette dialog to appear
    const dialog = page.locator(".command-dialog-content, [role='dialog']:not([data-nextjs-dialog])").first();
    await expect(dialog).toBeVisible({ timeout: 10000 });

    // Ensure dialog has search input
    const searchInput = dialog.locator("input").first();
    await expect(searchInput).toBeVisible();

    // Close dialog with Escape
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible({ timeout: 5000 });
  });

  test("4. Navigation between primary destinations via BottomDock", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForAppReady(page);

    const nav = page.getByRole("navigation", { name: "Navigasi utama" });
    await expect(nav).toBeVisible({ timeout: 10000 });
    const tabs = nav.locator(".dock-rail").getByRole("link");
    await expect(tabs).toHaveText(["Beranda", "", "", ""]);
    for (const [index, name] of ["Beranda", "Jelajah", "Populer", "Library"].entries()) {
      await expect(tabs.nth(index)).toHaveAccessibleName(name);
    }
    const searchLink = nav.getByRole("link", { name: "Cari", exact: true });
    await searchLink.click();
    await expect(page).toHaveURL(/\/search$/, { timeout: 15000 });
    await expect(searchLink).toHaveAttribute("aria-current", "page");
    await expect(tabs).toHaveText(["", "", "", ""]);

    // Verify search page input is visible
    const input = page.locator("input").first();
    await expect(input).toBeVisible();
  });

  test("5. Toast notification system lifecycle on real action", async ({ page }) => {
    test.setTimeout(45000);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await waitForAppReady(page);
    await page.locator('[data-hydrated="true"]').waitFor({ state: "visible", timeout: 15000 });

    // Locate the "Bersihkan cache" button and trigger click
    const clearCacheBtn = page.getByRole("button", { name: "Bersihkan cache" });
    await expect(clearCacheBtn).toBeVisible({ timeout: 10000 });
    await clearCacheBtn.click();

    // Verify toast is mounted in DOM and displays notification (success or error)
    const toastElement = page.locator('.yomirra-toast, [data-sonner-toast], [data-title]').first();
    await expect(toastElement).toBeVisible({ timeout: 15000 });
  });

  test("6. Multi-viewport overflow immunity across 1440, 834, 390, 320", async ({ page }) => {
    const viewports = [
      { width: 1440, height: 900 },
      { width: 834, height: 1194 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await waitForAppReady(page);

      const hasOverflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth;
      });
      expect(hasOverflow).toBe(false);
    }
  });
});
