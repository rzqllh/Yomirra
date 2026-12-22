import { setCompactViewport, test, expect, type Page } from "./fixtures";
import { withReader } from "./reader-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

function readingState(page: Page) {
  return page.evaluate(() => ({
    history: JSON.parse(localStorage.getItem("yomirra-history") ?? "{}").state?.items ?? {},
    stats: JSON.parse(localStorage.getItem("yomirra-stats") ?? "{}").state?.totalReadingTimeMs ?? 0,
    suggestions: Object.keys(localStorage).filter(key => key.startsWith("yomirra-save-suggestion")),
  }));
}

async function openReaderPrivacy(page: Page) {
  const panel = page.getByRole("dialog", { name: "Pengaturan pembaca" });
  if (!await panel.isVisible()) await page.getByRole("button", { name: "Pengaturan pembaca" }).click();
  const toggle = panel.getByRole("switch", { name: "Mode samaran", exact: true });
  await expect(toggle).toBeEnabled({ timeout: 30_000 });
  return { toggle, close: () => panel.getByRole("button", { name: "Tutup panel" }).click() };
}

test("start private before opening, switch chapters and resume only the current one", async ({ page, baseURL }) => {
  await setCompactViewport(page);
  await withReader(page, baseURL, { mode: "paged", chapters: [2, 1] }, async main => {
    await page.goto("/bookmark");
    const mobile = page.viewportSize()!.width < 768;
    await page.getByRole("button", { name: mobile ? "Buka menu akun" : "Buka menu akun tamu", exact: true }).click();
    const profileToggle = page.getByRole(mobile ? "switch" : "menuitemcheckbox", { name: "Mode samaran", exact: true });
    await expect(profileToggle).toBeEnabled({ timeout: 30_000 });
    await profileToggle.click();
    await expect(profileToggle).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await page.waitForLoadState("networkidle");
    await page.goto(main.path(1));
    const firstPrivacy = await openReaderPrivacy(page);
    await expect(firstPrivacy.toggle).toHaveAttribute("aria-checked", "true");
    await firstPrivacy.close();
    const range = page.getByRole("slider", { name: "Pindah halaman" });
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 1 dari 4");
    await page.keyboard.press("ArrowLeft");
    await expect(range).toHaveAttribute("aria-valuetext", "Halaman 2 dari 4");
    await page.keyboard.press("m");
    await expect(page.getByText("Samaran", { exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.goto(main.path());
    const privacy = await openReaderPrivacy(page);
    await expect(privacy.toggle).toHaveAttribute("aria-checked", "true");
    await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
    expect(await readingState(page)).toEqual({ history: {}, stats: 0, suggestions: [] });
    await privacy.toggle.press("Space");
    await expect(privacy.toggle).toHaveAttribute("aria-checked", "false");
    await privacy.close();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => Object.values((await readingState(page)).history)).toEqual([
      expect.objectContaining({ chapterId: main.chapters[0].id, pageIndex: 2 }),
    ]);
  });
});

test("private scrolling and page hide preserve a public cursor across reload", async ({ page, baseURL }) => {
  await withReader(page, baseURL, { mode: "vertical", pages: 12 }, async main => {
    await page.goto(main.path());
    await expect(page.locator(".reader-page-container[data-load-state=decoded]").first()).toBeVisible({ timeout: 30_000 });
    const privacy = await openReaderPrivacy(page);
    await privacy.toggle.click();
    await expect(privacy.toggle).toHaveAttribute("aria-checked", "true");
    await privacy.close();
    const before = await readingState(page);
    expect(Object.keys(before.history)).toHaveLength(1);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator("[data-reader-end-controls]")).toBeInViewport();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.waitForLoadState("networkidle");
    await page.reload();
    const restored = await openReaderPrivacy(page);
    await expect(restored.toggle).toHaveAttribute("aria-checked", "true");
    await restored.close();
    expect(await readingState(page)).toEqual(before);
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("yomirra-virtualizer-cache")))).toEqual([]);
  });
});
