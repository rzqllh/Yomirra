import { expect } from "./fixtures";
import type { Locator } from "@playwright/test";

export const longCardFixtureTitle = "A long title about a reader who enters an unfamiliar world and tries to find the lost library before sunrise";

export const cardMetadataFixture = {
  latestChapter: "Chapter 952",
  latestChapterTime: new Date(Date.now() - 23 * 60 * 60_000).toISOString(),
  score: 8.6,
  format: "MANHWA",
  description: "A reader searches for a forgotten story in a city of archives. The clues are scattered across a crowded library, where every book reveals another piece of the mystery. This fixture deliberately contains enough words for several lines of synopsis.",
};

export async function expectListCardGeometry(card: Locator, synopsis = false) {
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-manga-card", "list");
  const metadata = card.locator('[data-card-slot="release-metadata"]');
  await expect(metadata.locator('[data-card-slot="source"]')).toBeVisible();
  await expect(metadata.locator('[data-card-slot="chapter-rating"]')).toContainText("Ch. 952");
  await expect(metadata.locator('[data-card-slot="chapter-rating"]')).toContainText("8.6");
  await expect(metadata.locator('[data-card-slot="release-time"]')).toHaveAttribute("aria-label", /^(?:23 jam|1 hari) lalu$/);
  await expect.poll(() => card.evaluate((node, requireSynopsis) => {
    const cover = node.querySelector<HTMLElement>('[data-card-slot="cover"]')!;
    const content = node.querySelector<HTMLElement>('[data-card-slot="content"]')!;
    const title = content.querySelector<HTMLElement>('h3')!;
    const row = content.querySelector<HTMLElement>('[data-card-slot="release-metadata"]')!;
    const details = content.querySelector<HTMLElement>('.manga-card-synopsis');
    const rect = cover.getBoundingClientRect();
    const bounds = content.getBoundingClientRect();
    const titleStyle = getComputedStyle(title);
    const childRects = Array.from(row.children).map(el => el.getBoundingClientRect());
    const sourceText = row.querySelector<HTMLElement>('[data-card-slot="source"] > span');
    const chapterText = row.querySelector<HTMLElement>('.manga-card-release-chapter');
    return {
      withinCover: bounds.bottom <= rect.bottom + 1,
      titleFits: title.clientHeight <= 2 * parseFloat(titleStyle.lineHeight) + 1 && parseFloat(titleStyle.fontSize) >= 14,
      metadataFits: row.scrollWidth <= row.clientWidth + 1 && Math.max(...childRects.map(r => r.top)) - Math.min(...childRects.map(r => r.top)) <= 6,
      readableSource: Boolean(sourceText && sourceText.scrollWidth <= sourceText.clientWidth + 1),
      readableChapter: Boolean(chapterText && chapterText.scrollWidth <= chapterText.clientWidth + 1),
      synopsisFits: !requireSynopsis || Boolean(details && details.clientHeight <= 3 * parseFloat(getComputedStyle(details).lineHeight) + 1 && details.getBoundingClientRect().bottom <= rect.bottom + 1),
    };
  }, synopsis)).toEqual({withinCover:true,titleFits:true,metadataFits:true,readableSource:true,readableChapter:true,synopsisFits:true});
}
