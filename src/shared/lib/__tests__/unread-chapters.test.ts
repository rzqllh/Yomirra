import { describe, expect, it } from "vitest";
import type { HistoryItem } from "@/shared/store/history-store";
import type { ChapterPosition, MangaUpdateItem } from "@/shared/types/update";
import { completedPosition, unreadCount } from "../unread-chapters";

const title = { sourceId: "shinigami", mangaId: "work", mangaTitle: "Work" };
const update = (last: number): MangaUpdateItem => ({
  ...title, latestChapterNumber: last, latestChapterId: String(last),
  unreadChapters: Array.from({ length: last }, (_, i): ChapterPosition => [null, i + 1]),
});
const reached = (n: number, percent: number): HistoryItem => ({
  ...title, chapterId: String(n), chapterTitle: "Chapter " + n, seriesProgressPercent: percent, readAt: 1,
});

describe("Library unread badges", () => {
  it("reconciles a missing completion cursor with the latest chapter reached without marking it complete", () => {
    const row = update(118);
    const latest = reached(118, 100);
    expect(unreadCount(row, { latest })).toBe(0);
    expect(unreadCount({ ...row, unreadChapters: undefined }, { latest })).toBe(0);
    expect(completedPosition(latest)).toBeUndefined();
    expect(row.unreadChapters).toHaveLength(118);
    expect(row.readThrough).toBeUndefined();
    expect(unreadCount({ ...row, manualUnread: true }, { latest })).toBe(1);
  });

  it("uses the furthest comparable chapter even after a reread or a stale 100% label", () => {
    const history = { furthest: reached(9, 6), reread: { ...reached(2, 1), readAt: 2 } };
    expect(unreadCount(update(152), history)).toBe(143);
    expect(unreadCount({ ...update(152), readThrough: [null, 12] }, history)).toBe(140);
    expect(unreadCount({ ...title, unreadChapters: [[null, 118], [null, 118.5], [null, 121]] },
      { old: reached(118, 100) })).toBe(2);
  });

  it("scopes history to verified bindings and ignores notices and incompatible volume numbering", () => {
    const mirror = { ...reached(7, 70), sourceId: "mirror" };
    const history = {
      mirror, other: { ...reached(9, 90), mangaId: "different" },
      notice: { ...reached(10, 100), chapterTitle: "Pengumuman", chapterNumber: 10 },
      volume: { ...reached(10, 100), chapterTitle: "Vol. 1 Chapter 10" },
    };
    expect(unreadCount(update(10), history)).toBe(10);
    expect(unreadCount(update(10), history, [title, mirror])).toBe(3);
    expect(unreadCount({ ...title, unreadChapters: [[1, 10], [2, 1]] }, history)).toBe(1);
  });

  it("uses page progress or the series fallback but never guesses a chapter from an opaque ID", () => {
    const cursor = { ...title, chapterId: "118", readAt: 1, chapterNumber: 118 };
    expect(unreadCount(update(118), { cursor: { ...cursor, progressPercent: 25 } })).toBe(0);
    expect(unreadCount(update(118), { cursor: { ...cursor, totalChapters: 118 } })).toBe(0);
    expect(unreadCount(update(118), { cursor: { ...cursor, chapterNumber: undefined, seriesProgressPercent: 100 } })).toBe(118);
  });
});
