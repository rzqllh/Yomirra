import { expect, test } from "./fixtures";

for (const width of [320, 360, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`settings chrome fits ${width}px in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((selectedTheme) => {
        localStorage.setItem("theme", selectedTheme);
        localStorage.setItem("yomirra-onboarding", JSON.stringify({
          state: { hasCompletedOnboarding: true }, version: 0,
        }));
      }, theme);
      await page.goto("/settings");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
      await expect(page.getByTestId("splash-screen")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      const categories = page.getByRole("navigation", { name: "Kategori pengaturan" });
      const accountCategory = categories.getByRole("link", { name: "Akun", exact: true });
      const appearanceCategory = categories.getByRole("link", { name: "Tampilan", exact: true });
      await expect(accountCategory).toHaveAttribute("aria-current", "location");
      await expect(appearanceCategory).not.toHaveAttribute("aria-current", "location");
      expect(await appearanceCategory.evaluate((element) => getComputedStyle(element).boxShadow)).toBe("none");
      expect((await appearanceCategory.boundingBox())!.height).toBeGreaterThanOrEqual(44);

      const nav = page.getByRole("navigation", { name: "Navigasi utama" });
      if (width < 768) {
        await expect(nav).toBeVisible();
        await expect(nav.getByRole("link", { name: "Beranda" })).toBeVisible();
        for (const label of ["Bahasa utama", "Jeda pemeriksaan", "Periksa otomatis saat dibuka"]) {
          const title = page.getByText(label, { exact: true }).and(page.locator("div"));
          await expect(title).toBeVisible();
          const fits = await title.evaluate((element) => element.scrollWidth <= element.clientWidth);
          expect(fits, label).toBe(true);
        }
        for (const label of ["Bahasa utama", "Jeda pemeriksaan"]) {
          const title = page.getByText(label, { exact: true });
          const control = page.getByRole("button", { name: new RegExp(`^${label}:`) });
          await expect(control).toBeVisible();
          expect((await control.boundingBox())!.y).toBeGreaterThan((await title.boundingBox())!.y);
        }
      } else {
        await expect(page.getByRole("navigation", { name: "Lokasi halaman" })).toBeVisible();
        const search = page.getByRole("button", { name: "Cari komik…", exact: true });
        await expect(search).toBeVisible();
        await expect(search).toHaveAttribute("aria-keyshortcuts", /^(Control|Meta)\+K$/);
      }
      await page.screenshot({ path: info.outputPath("settings.png"), animations: "disabled" });
    });
  }
}
