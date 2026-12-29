import { test, expect, type Page } from "./fixtures";
import { withReader } from "./reader-fixture";
import { prepareTitleSearch } from "./search-fixture";

test.use({ serviceWorkers: "block", reducedMotion: "reduce", viewport: { width: 320, height: 720 } });

async function enlarged(page: Page, name: string, mode: "light" | "dark") {
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await expect(page.locator("html")).toHaveClass(new RegExp(mode));
  const button = page.getByRole("button", { name, exact: true }).first();
  await expect(button).toBeVisible();
  await button.focus();
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport();
  expect(await page.evaluate(() => [innerWidth, document.documentElement.clientWidth,
    document.documentElement.scrollWidth, getComputedStyle(document.documentElement).fontSize])).toEqual([320, 320, 320, "32px"]);
  const box = (await button.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  if (name === "Pengaturan pembaca") {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await button.press("Enter");
}

for (const mode of ["light", "dark"] as const) {
  test("320px at 200% keeps keyboard actions reachable in " + mode, async ({ page, baseURL }) => {
    await page.emulateMedia({ colorScheme: mode });
    await withReader(page, baseURL, { mode: "paged" }, async main => {
      await page.goto(main.path());
      await expect(page.locator(".reader-page-container")).toHaveAttribute("data-load-state", "decoded");
      await enlarged(page, "Pengaturan pembaca", mode);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.goto("/bookmark?tab=collection");
      await enlarged(page, "Buat Koleksi", mode);
      await expect(page.getByRole("dialog", { name: "Koleksi Baru" })).toBeVisible();
      await page.keyboard.press("Escape");
      await page.goto("/settings");
      const theme = mode === "dark" ? "Gelap" : "Terang";
      await enlarged(page, theme, mode);
      await expect(page.getByRole("button", { name: theme, exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    });
  });
}

test("title search and collection names preserve Unicode and trim surrounding whitespace", async ({ page }) => {
  await prepareTitleSearch(page);
  await page.route("**/api/sources/search?**", route => route.fulfill({ json: { data: {
    resultsBySource: { shinigami: { results: [], hasNextPage: false } },
  } } }));
  await page.goto("/search");
  const query = page.getByRole("textbox", { name: "Cari komik", exact: true });
  const term = "東京🌙" + "x".repeat(97);
  for (const text of [term, term + "z", "   "]) {
    await query.fill("  " + text + "  ");
    await query.press("Enter");
    await expect(page).toHaveURL(url => url.searchParams.get("q") === (text.trim() || null));
  }
  await page.goto("/bookmark?tab=collection");
  await page.getByRole("button", { name: "Buat Koleksi" }).click();
  const dialog = page.getByRole("dialog", { name: "Koleksi Baru" });
  const input = dialog.getByRole("textbox", { name: "Nama Koleksi" });
  const save = dialog.getByRole("button", { name: "Buat", exact: true });
  await input.fill("   ");
  await expect(save).toBeDisabled();
  const name = " 東京🌙" + "x".repeat(35);
  expect(name).toHaveLength(40);
  await input.fill(name);
  await input.press("z");
  await expect(input).toHaveValue(name);
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByText(name.trim(), { exact: true }).first()).toBeVisible();
});
