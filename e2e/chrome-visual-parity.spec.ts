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

      await expect(page.getByRole("navigation", { name: "Kategori pengaturan" })).toHaveCount(0);
      await expect(page.locator("[data-settings-content] > section[data-settings-section]")).toHaveCount(5);
      await expect(page.locator("#akun h2")).toHaveText("Akun & Sinkronisasi");
      await expect(page.locator("#tampilan h2")).toHaveText("Tampilan");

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
