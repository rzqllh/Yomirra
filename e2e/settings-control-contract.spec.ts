import { test, expect } from "./fixtures";

for (const [width, height] of [[375, 812], [390, 844]] as const) {
  test(`category anchors and compact dock stay in the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      localStorage.setItem("theme", "light");
      localStorage.setItem("yomirra-onboarding", JSON.stringify({ state: { hasCompletedOnboarding: true }, version: 0 }));
    });
    await page.goto("/settings");
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    await expect(page.getByTestId("splash-screen")).toHaveCount(0);
    const nav = page.getByRole("navigation", { name: "Kategori pengaturan" });
    const reading = nav.getByRole("link", { name: "Membaca" });
    const dock = page.getByRole("navigation", { name: "Navigasi utama" });
    await expect(dock).toBeVisible();
    await reading.click();
    await expect(reading).toHaveAttribute("aria-current", "location");
    await expect(reading).toBeInViewport({ ratio: 1 });
    await expect.poll(() => nav.evaluate(element => {
      const section = document.querySelector("#membaca")!.getBoundingClientRect();
      return Math.round(section.top - element.getBoundingClientRect().bottom);
    })).toBeGreaterThanOrEqual(0);
    await expect(page.locator("#membaca h2")).toBeInViewport();
    await expect(dock).toHaveAttribute("data-compact", "true");
    // A drawer transition can establish a containing block for fixed children.
    await page.locator("[vaul-drawer-wrapper]").evaluate(element => {
      element.style.transform = "translateZ(0)";
    });
    await expect.poll(() => dock.evaluate(element => Math.round(
      window.innerHeight - element.getBoundingClientRect().bottom
    ))).toBe(0);
    await page.locator("[vaul-drawer-wrapper]").evaluate(element => {
      element.style.removeProperty("transform");
    });
    const pair = dock.locator(".dock-pair");
    await expect(pair).toBeInViewport({ ratio: 1 });
    const inkHeights = () => pair.locator(".yomirra-dock-glass").evaluateAll(layers =>
      layers.map(layer => Math.round(layer.getBoundingClientRect().height))
    );
    await expect.poll(inkHeights).toEqual([40, 40]);
    await expect(pair).toHaveCSS("height", "56px"); // Keep the full touch target.
    await page.screenshot({ path: test.info().outputPath("settings-sticky.png"), scale: "css" });
    await dock.getByRole("link", { name: "Cari" }).click();
    await expect(page).toHaveURL(/\/search(?:\?.*)?$/, { timeout: 30000 });
    await expect(page.getByRole("textbox", { name: "Cari komik" })).toBeVisible({ timeout: 15000 });
    await page.goBack();
    await expect(nav).toBeVisible({ timeout: 30000 });
    await expect(page).toHaveURL(/\/settings#membaca$/);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(nav.getByRole("link", { name: "Penyimpanan" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("Settings controls persist preferences and expose honest, accessible states", async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem("yomirra-onboarding", JSON.stringify({ state: { hasCompletedOnboarding: true }, version: 0 })));
  await page.goto("/settings");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator('[data-testid="splash-screen"]')).toHaveCount(0);
  const readingPreference = page.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+", exact: true });
  await expect(readingPreference).toBeEnabled();
  await expect(readingPreference).not.toBeChecked();
  await readingPreference.click();
  await expect(page.getByRole("checkbox", { name: "Saya berusia 18 tahun ke atas", exact: true })).toBeVisible();
  await page.getByText("Saya berusia 18 tahun ke atas", { exact: true }).click();
  await page.getByRole("button", { name: "Aktifkan preferensi 18+", exact: true }).click();
  await expect(readingPreference).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Hemat data", exact: true })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Hemat data", exact: true }).check();
  await expect(page.getByRole("checkbox", { name: "Hemat data", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Periksa otomatis saat dibuka", exact: true }).uncheck();
  await expect(page.getByRole("button", { name: "Jeda pemeriksaan: 6 Jam (Default)", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: /^Bahasa utama:/ }).click();
  await page.getByRole("menuitemradio", { name: "English", exact: true }).click();
  await page.getByRole("button", { name: "Gelap", exact: true }).click();
  await page.getByRole("button", { name: "Kitsune Gold" }).click();
  await page.getByRole("button", { name: "Kiri", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  const canvas = page.getByRole("group", { name: "Latar bacaan" });
  const preview = page.locator(".settings-canvas-preview");
  const sample = preview.locator(".reader-preview-page");
  const artwork = await sample.evaluate(el => getComputedStyle(el).backgroundColor);
  for (const [label, expected] of [
    ["Hitam OLED", "rgb(0, 0, 0)"], ["Terang (Mist)", "rgb(238, 240, 245)"],
    ["Ikuti tema aplikasi", "rgb(0, 0, 0)"], ["Laguna gelap", "rgb(0, 49, 53)"],
  ]) {
    const choice = canvas.getByRole("button", { name: label, exact: true });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
    await expect(preview).toHaveCSS("background-color", expected);
    await expect(sample).toHaveCSS("background-color", artwork);
    await expect.poll(() => preview.evaluate(element => {
      const dock = document.querySelector(".dock-pair")!.getBoundingClientRect();
      return element.getBoundingClientRect().bottom <= dock.top;
    })).toBe(true);
  }
  await canvas.locator("..").screenshot({ path: test.info().outputPath("canvas-preview.png"), scale: "css" });
  await expect(page.getByRole("link", { name: /^Kelola sumber/ })).toHaveAttribute("href", "/sources");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-surface", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "kitsune-gold");
  await expect(canvas.getByRole("button", { name: "Laguna gelap" })).toHaveAttribute("aria-pressed", "true");
  await expect(preview).toHaveCSS("background-color", "rgb(0, 49, 53)");
  await expect(page.getByRole("button", { name: "Kiri", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const dock = page.getByRole("navigation", { name: "Navigasi utama" });
  const orb = dock.getByRole("link", { name: "Cari", exact: true });
  await expect(orb).toBeVisible();
  const gap = await dock.locator(".dock-pair").evaluate((element) => {
    const railEl = element.querySelector(".dock-rail .yomirra-dock-glass");
    const orbEl = element.querySelector(".search-orb .yomirra-dock-glass");
    if (!railEl || !orbEl) throw new Error("Missing dock rail or search orb");
    return railEl.getBoundingClientRect().left - orbEl.getBoundingClientRect().right;
  });
  expect(gap).toBeCloseTo(10, 1);
  await expect(page.getByRole("checkbox", { name: "Hemat data", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Periksa otomatis saat dibuka", exact: true })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Jeda pemeriksaan: 6 Jam (Default)", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Bahasa utama: English", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+", exact: true }).uncheck();
  await expect(page.getByRole("checkbox", { name: "Tampilkan kategori bacaan 18+", exact: true })).not.toBeChecked();
});
