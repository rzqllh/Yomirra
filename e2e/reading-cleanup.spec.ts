import { setCompactViewport, expect, test, type Page } from "./fixtures";
import { prepareTitleSearch } from "./search-fixture";

test.use({ serviceWorkers: "block", actionTimeout: 15_000 });
test.describe.configure({ timeout: 120_000 });

async function seed(page: Page) {
  await prepareTitleSearch(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("cleanup-seed")) return;
    sessionStorage.setItem("cleanup-seed", "1");
    const history: Record<string, unknown> = {};
    const items: Record<string, unknown> = {};
    const statuses: Record<string, string> = {};
    for (const [index, days] of [61, 110, 59, 65].entries()) {
      const title = ["Bulan", "Bintang", "Matahari", "Awan"][index];
      const mangaId = "work-" + index;
      const id = "saved-" + index;
      const ref = { mangaId, sourceId: "shinigami", coverUrl: "/cover.png" };
      const readAt = Date.now() - days * 86_400_000;
      const date = new Date(readAt).toISOString();
      history[id] = { ...ref, chapterId: "c1", chapterTitle: "Chapter 1", mangaTitle: title,
        savedTitleId: id, readAt, pageIndex: 1, totalPages: 10 };
      items[id] = { ...ref, title, id, addedAt: date, updatedAt: date, lastReadAt: date, isBookmarked: true };
      statuses[index === 1 ? "shinigami::" + mangaId : id] = index === 3 ? "plan-to-read" : "reading";
    }
    localStorage.setItem("yomirra-settings", JSON.stringify({ version: 7, state: { checkOnAppStart: false } }));
    localStorage.setItem("yomirra-library", JSON.stringify({ version: 1, state: { items } }));
    localStorage.setItem("yomirra-history", JSON.stringify({ version: 2, state: { items: history, _hasHydrated: true } }));
    localStorage.setItem("yomirra-collections", JSON.stringify({ version: 1, state: { readingStatusByManga: statuses } }));
  });
  await page.goto("/bookmark");
  const disclosure = page.getByText("Kelola riwayat", { exact: true });
  await expect(disclosure).toBeVisible();
  await disclosure.click();
  const panel = page.getByRole("region", { name: "Rapikan Lanjut Baca" });
  await expect(panel).toContainText("lebih dari 60 hari", { timeout: 40_000 });
  return panel;
}

function statuses(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-collections")!).state.readingStatusByManga);
}

test("cleanup requires confirmation, supports keyboard undo and keeps history intact", async ({ page }) => {
  await setCompactViewport(page);
  const panel = await seed(page);
  const before = await statuses(page);
  const original = await page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-history")!).state.items);
  const action = panel.getByRole("button", { name: "Tunda 2 bacaan" });
  await expect(action).toBeEnabled();
  expect(before).toEqual({
    "saved-0": "reading", "shinigami::work-1": "reading", "saved-2": "reading", "saved-3": "plan-to-read",
  });
  await action.press("Enter");
  const undo = panel.getByRole("button", { name: "Batalkan penundaan" });
  await expect(undo).toBeFocused();
  await expect(page.getByText("2 bacaan aktif")).toBeVisible();
  expect(await statuses(page)).toEqual({ ...before, "saved-0": "on-hold", "shinigami::work-1": "on-hold" });
  await undo.press("Space");
  await expect(page.getByText("4 bacaan aktif")).toBeVisible();
  expect(await statuses(page)).toEqual(before);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("yomirra-history")!).state.items)).toEqual(original);
});

test("threshold and confirmed hold persist on reload", async ({ page }) => {
  const panel = await seed(page);
  const days = panel.getByLabel("Lama tidak dibaca");
  await days.selectOption("180");
  await expect(panel.getByRole("button")).toHaveCount(0);
  await days.selectOption("90");
  await page.reload();
  await page.getByText("Kelola riwayat", { exact: true }).click();
  await expect(days).toHaveValue("90", { timeout: 25_000 });
  await panel.getByRole("button", { name: "Tunda 1 bacaan" }).press("Enter");
  await expect(page.getByText("3 bacaan aktif")).toBeVisible();
  await page.reload();
  await expect(page.getByText("3 bacaan aktif")).toBeVisible({ timeout: 25_000 });
  expect((await statuses(page))["shinigami::work-1"]).toBe("on-hold");
  await page.getByText("Kelola riwayat", { exact: true }).click();
  await expect(panel.getByRole("button")).toHaveCount(0);
});
