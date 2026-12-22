import { expect, test } from "./fixtures";
import { openHomeWithFeed } from "./home-feed";

test.describe.configure({ timeout: 60_000 });

for (const [width, theme] of [[320, "light"], [360, "dark"]] as const) {
  test(`dock fits ${width}px in ${theme} and tracks back/forward horizontally`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.addInitScript((selectedTheme) => {
      localStorage.setItem("theme", selectedTheme);
      localStorage.setItem("yomirra-onboarding", JSON.stringify({
        state: { hasCompletedOnboarding: true }, version: 0,
      }));
    }, theme);
    await page.goto("/search");
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));

    await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0, { timeout: 30_000 });
    const dock = page.getByRole("navigation", { name: "Navigasi utama" });
    const pill = dock.locator(".yomirra-dock-indicator[data-visible]");
    const orb = dock.getByRole("link", { name: "Cari" });
    await expect(orb).toHaveAttribute("aria-current", "page");
    await expect(pill).toHaveCount(0);
    const first = (await orb.boundingBox())!;
    expect(first.width).toBe(56);
    expect(first.x).toBeGreaterThanOrEqual(0);
    expect(first.x + first.width).toBeLessThanOrEqual(width);

    await dock.getByRole("link", { name: "Library" }).click();
    await expect(page).toHaveURL(/\/bookmark$/, { timeout: 20_000 });
    await expect(dock.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    await expect(pill).toBeVisible();
    await expect.poll(async () => Math.abs((await pill.boundingBox())!.x -
      (await dock.getByRole("link", { name: "Library" }).boundingBox())!.x)).toBeLessThan(1);
    const pair = (await dock.locator(".dock-pair").boundingBox())!;
    expect(pair.x).toBeGreaterThanOrEqual(0);
    expect(pair.x + pair.width).toBeLessThanOrEqual(width);
    const rail = (await dock.locator(".dock-rail").boundingBox())!;
    expect(rail.height).toBe(56);
    const gap = await dock.locator(".dock-pair").evaluate((element) => {
      const railEl = element.querySelector(".dock-rail");
      const orbEl = element.querySelector(".search-orb");
      if (!railEl || !orbEl) throw new Error("Missing dock rail or search orb");
      return orbEl.getBoundingClientRect().left - railEl.getBoundingClientRect().right;
    });
    expect(gap).toBeCloseTo(10, 1);

    await page.goBack();
    await expect(page).toHaveURL(/\/search$/);
    await expect(pill).toHaveCount(0);
    await expect(orb).toHaveAttribute("aria-current", "page");
    await page.goForward();
    await expect(page).toHaveURL(/\/bookmark$/, { timeout: 20_000 });
    await expect(dock.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const [width, side, motion] of [[320, "left", "reduce"], [390, "right", "no-preference"]] as const) {
  test(`scrubbing to Library aligns the full active label at ${width}px with ${motion} motion`, async ({ page }) => {
    await page.setViewportSize({ width, height: 730 });
    await page.emulateMedia({ reducedMotion: motion });
    await page.addInitScript(position => {
      localStorage.setItem("yomirra-onboarding", JSON.stringify({ version: 0, state: { hasCompletedOnboarding: true } }));
      localStorage.setItem("yomirra-settings", JSON.stringify({
        version: 7, state: { checkOnAppStart: false, searchDockPosition: position },
      }));
    }, side);
    await page.goto("/library");
    await expect(page.getByTestId("splash-screen")).toHaveCount(0);
    const dock = page.getByRole("navigation", { name: "Navigasi utama" });
    await expect(dock).toHaveAttribute("data-search-side", side);
    const rail = dock.locator(".dock-rail");
    const start = rail.getByRole("link", { name: "Jelajah" });
    const target = rail.getByRole("link", { name: "Library" });
    await expect(start).toHaveAttribute("aria-current", "page");
    const from = (await start.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2 - 7, to.y + to.height / 2, { steps: 9 });
    const pull = await target.evaluate(link => link.style.getPropertyValue("--pull"));
    expect(Boolean(pull)).toBe(motion !== "reduce");
    await page.mouse.up();
    await expect(page).toHaveURL(/\/bookmark$/);
    await expect(target).toHaveAttribute("aria-current", "page");
    await expect(target).toHaveText("Library");
    await expect.poll(() => rail.evaluate(node => {
      const active = node.querySelector(".dock-current")!.getBoundingClientRect();
      const pill = node.querySelector(".yomirra-dock-indicator")!.getBoundingClientRect();
      return Math.max(Math.abs(active.left - pill.left), Math.abs(active.right - pill.right));
    })).toBeLessThan(1);
  });
}

test("desktop onboarding keeps the primary action in view and supports the keyboard", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openHomeWithFeed(page, baseURL);
  const dialog = page.getByRole("dialog");
  const next = dialog.getByRole("button", { name: "Lanjut" });
  await expect(next).toBeInViewport({ timeout: 30_000 });
  await expect(dialog.getByRole("button", { name: "Langkah 1" })).toHaveAttribute("aria-current", "step");
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("button", { name: "Langkah 2" })).toHaveAttribute("aria-current", "step");
  await dialog.getByRole("button", { name: "Lewati" }).click();
  await expect(dialog).toHaveCount(0);
});

test.describe("desktop keyboard input", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1440, height: 620 } });

  test("settings remain keyboard-scrollable without a visible scrollbar", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("yomirra-onboarding", JSON.stringify({
        state: { hasCompletedOnboarding: true }, version: 0,
      }));
    });
    await page.goto("/settings");
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0);
    expect(await page.locator("html").evaluate((element) => {
      return getComputedStyle(element).scrollbarWidth === "none" ||
        getComputedStyle(element, "::-webkit-scrollbar").display === "none";
    })).toBe(true);
    await page.keyboard.press("PageDown");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });
});
