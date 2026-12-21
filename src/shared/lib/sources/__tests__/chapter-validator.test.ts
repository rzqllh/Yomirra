import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/shared/api-client";
import { useLibraryStore } from "@/shared/store/library-store";
import { useUpdateStore } from "@/shared/store/update-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { scanLibraryUpdates } from "@/shared/lib/update-checker";
import { chapterBindingKey } from "@/shared/lib/canonical-chapters";
import { chapterIssues, findGapRescue, isNoticeChapter, validateChapter } from "../chapter-validator";

vi.mock("@/shared/api-client", () => ({ apiClient: { getChapters: vi.fn(), pagesQuery: vi.fn() } }));

const chapter = (number: number, title = "Chapter " + number, pageCount?: number) =>
  ({ number, title, pageCount, id: "c" + number, mangaId: "m", date: "", isLocked: false });

describe("chapter sequence", () => {
  it("sorts numerically without mutating the input or inventing a gap before the first release", () => {
    const input = Object.freeze([chapter(11), chapter(8), chapter(9)]);
    expect([...chapterIssues("m", input)]).toEqual([
      ["c9", { number: 9, duplicate: false, gap: { first: 10, last: 10 } }],
    ]);
    expect(input.map(entry => entry.number)).toEqual([11, 8, 9]);
  });

  it("keeps fractions distinct and reports only missing integers between them", () => {
    expect(chapterIssues("m", [chapter(45), chapter(44.5), chapter(44)]).size).toBe(0);
    const issues = chapterIssues("m", [chapter(44), chapter(45.5), chapter(44.5), chapter(48)]);
    expect(issues.get("c44.5")?.gap).toEqual({ first: 45, last: 45 });
    expect(issues.get("c45.5")?.gap).toEqual({ first: 46, last: 47 });
    expect(issues.size).toBe(2);
  });

  it("marks every distinct 45, 45.0 and 45 Fixed release and keeps a following gap", () => {
    const input = [chapter(45), { ...chapter(45, "45.0"), id: "decimal" },
      { ...chapter(45, "45 Fixed"), id: "fixed", number: null }, chapter(47)];
    const issues = chapterIssues("m", input);
    expect([...issues.keys()]).toEqual(["c45", "decimal", "fixed"]);
    for (const issue of issues.values()) {
      expect(issue).toEqual({ duplicate: true, number: 45, gap: { first: 46, last: 46 } });
    }
    expect(chapterIssues("m", [chapter(45), chapter(45)]).size).toBe(0);
  });

  it("keeps volumes, foreign chapters, conflicting labels and notices out of the sequence", () => {
    const input = [
      { ...chapter(44), volume: "1" }, { ...chapter(46), volume: "1" },
      { ...chapter(45), volume: "2" }, { ...chapter(45), volume: "1", mangaId: "other" },
      { ...chapter(45, "Ch. 50"), volume: "1" }, { ...chapter(45, "Ch. 45 Info"), volume: "1" },
      { ...chapter(45, "Special"), volume: "1", number: null },
      { ...chapter(45, "Chapter 45", 2), volume: "1" },
    ];
    expect([...chapterIssues("m", input)]).toEqual([
      ["c44", { number: 44, duplicate: false, gap: { first: 45, last: 45, volume: 1 } }],
    ]);
    expect(chapterIssues("m", input, { format: "4-koma" }).size).toBe(0);
  });

  it("represents even a very wide gap with a single range", () => {
    expect(chapterIssues("m", [chapter(0), chapter(1e9)]).get("c0")?.gap).toEqual({ first: 1, last: 999999999 });
  });
});

describe("exact gap rescue", () => {
  const gap = { first: 45, last: 45 };
  it("selects the earliest unique unlocked integer inside a gap in the same volume", () => {
    const target = { ...chapter(46, "Vol. 3 Ch. 46.0"), volume: "3" };
    expect(findGapRescue({ ...gap, last: 47, volume: 3 }, "m", [
      { ...chapter(47), volume: "3" }, target, chapter(45), { ...chapter(45), volume: "2" },
    ])).toEqual({ number: 46, chapter: target });
  });
  it("rejects approximate, foreign, locked, ambiguous, malformed and notice releases", () => {
    for (const candidates of [
      [chapter(44), chapter(44.999), chapter(45.001), chapter(46)],
      [{ ...chapter(45), mangaId: "another" }], [{ ...chapter(45), id: " " }],
      [{ ...chapter(45), isLocked: true }], [{ ...chapter(45), isLocked: undefined }],
      [chapter(45), { ...chapter(45, "45 Fixed"), id: "fixed", isLocked: true }],
      [{ ...chapter(45), chapterNumber: "46" }], [chapter(45, "Chapter 45 - Promo")],
      [chapter(45, undefined, 2)], [{ ...chapter(45), isNotice: true }],
    ]) expect(findGapRescue(gap, "m", candidates)).toBeUndefined();
  });
});

describe("notice classification", () => {
  it.each(["Notice", "Chapter 93 (PENGUMUMAN)", "Hiatus!", "promo: 11", "Info [EN]", "12 - IKLAN"])(
    "flags whole words in %s even in short-form series", title => {
      const input = chapter(93, title, 3);
      expect(validateChapter(input, { genres: ["4-koma"] })).toEqual({ ...input, isNotice: true });
      expect(input).not.toHaveProperty("isNotice");
    });
  it.each(["Noticed", "Information", "Promosi", "Pengumumannya", "info_extra", "Mengiklankan"])(
    "rejects partial matches in %s", title => expect(isNoticeChapter({ title })).toBe(false));
  it("requires a resolved positive integer page count", () => {
    for (const pages of [undefined, 0, -1, 1.5, NaN, 3]) expect(isNoticeChapter(chapter(1, undefined, pages))).toBe(false);
    for (const pages of [1, 2]) expect(isNoticeChapter(chapter(1, undefined, pages))).toBe(true);
    expect(isNoticeChapter(chapter(1, undefined, 4), undefined, true)).toBe(false);
  });
  it.each(["4-koma", "4 Koma", "4koma", "Yonkoma", "OneShot", "One-shot", "One shot"])(
    "exempts verified %s", format => {
      const short = chapter(2, undefined, 1);
      expect(isNoticeChapter(short, { format })).toBe(false);
      expect(isNoticeChapter(short, { genres: [format] })).toBe(false);
      expect(isNoticeChapter(short, { vibeTags: [format] })).toBe(false);
      expect(isNoticeChapter({ ...short, title: "Chapter 2 (" + format + ")" })).toBe(false);
      expect(isNoticeChapter(short, { genres: ["14koma", "oneshots"] })).toBe(true);
    });
});

describe("notice scans", () => {
  const scan = () => scanLibraryUpdates({ forceRefresh: true });
  const update = () => useUpdateStore.getState().items.saved;
  const library = { id: "saved", sourceId: "s", mangaId: "m", title: "Komik", coverUrl: "cover",
    addedAt: "2026-01-01", updatedAt: "2026-01-01" };
  async function seed() {
    useLibraryStore.setState({ items: { saved: library } });
    vi.mocked(apiClient.getChapters).mockResolvedValue([chapter(10, undefined, 7)]);
    await scan();
  }
  afterEach(() => {
    useUpdateStore.setState({ items: {} });
    useHistoryStore.setState({ items: {} });
    useLibraryStore.setState({ items: {} });
    useSettingsStore.getState().setSuppressNoticeUpdates(true);
    vi.resetAllMocks();
  });

  it("ignores notices before selecting the latest real release, including an equal-numbered replacement", async () => {
    await seed();
    const promo = chapter(99, "Chapter 99 - promo");
    vi.mocked(apiClient.getChapters).mockResolvedValue([promo, chapter(11, undefined, 2), chapter(10)]);
    expect((await scan()).updatesDetected).toBe(0);
    expect(update()).toMatchObject({ latestChapterId: "c10", unreadChapters: [[null, 10]] });
    expect(useUpdateStore.getState().getUnreadCount()).toBe(0);
    vi.mocked(apiClient.getChapters).mockResolvedValue([promo, chapter(11, undefined, 3), chapter(10)]);
    expect((await scan()).updatesDetected).toBe(1);
    expect(update()).toMatchObject({ latestChapterId: "c11", unreadChapters: [[null, 10], [null, 11]] });
    expect(useUpdateStore.getState().getUnreadCount()).toBe(1);
    expect(apiClient.pagesQuery).not.toHaveBeenCalled();
  });

  it("checks new manifests only and remembers exact short bindings across scans", async () => {
    await seed();
    vi.mocked(apiClient.getChapters).mockResolvedValue([chapter(11), chapter(10), chapter(9)]);
    vi.mocked(apiClient.pagesQuery).mockReturnValue({ queryKey: ["pages", "test"],
      queryFn: async () => ({ chapterId: "c11", pages: [{ index: 1, url: "/image" }] }) });
    expect((await scan()).updatesDetected).toBe(0);
    expect((await scan()).updatesDetected).toBe(0);
    expect(apiClient.pagesQuery).toHaveBeenCalledExactlyOnceWith("s", "m", "c11");
    expect(update().shortChapterKeys).toEqual([chapterBindingKey({ ...library, chapterId: "c11" })]);
    expect(update().unreadChapters).toEqual([[null, 9], [null, 10]]);
  });

  it("defers on a rate limit and treats unrelated or unavailable manifests as inconclusive", async () => {
    await seed();
    const previous = update();
    vi.mocked(apiClient.getChapters).mockResolvedValue([chapter(12), chapter(11)]);
    vi.mocked(apiClient.pagesQuery).mockReturnValueOnce({ queryKey: ["pages", "test"],
      queryFn: async () => { throw { status: 429 }; } });
    expect((await scan()).deferred?.keys).toEqual(["s::m"]);
    expect(update()).toBe(previous);
    vi.mocked(apiClient.pagesQuery).mockReturnValueOnce({ queryKey: ["pages", "test"],
      queryFn: async () => ({ chapterId: "c13", pages: [{ index: 1, url: "/page" }] }) })
      .mockReturnValueOnce({ queryKey: ["pages", "down"], queryFn: async () => { throw new Error("unavailable"); } });
    expect((await scan()).updatesDetected).toBe(1);
    expect(update().unreadChapters).toEqual([[null, 11], [null, 12]]);
  });

  it("allows opting in, then clears a previously announced notice even on a notice-only scan", async () => {
    await seed();
    const settings = useSettingsStore.getState();
    settings.setSuppressNoticeUpdates(false);
    vi.mocked(apiClient.getChapters).mockResolvedValue([chapter(99, "Chapter 99 (Hiatus)")]);
    expect((await scan()).updatesDetected).toBe(1);
    expect(update().unreadChapters).toEqual([[null, 99]]);
    settings.setSuppressNoticeUpdates(true);
    expect((await scan()).updatesDetected).toBe(0);
    expect(update().latestChapterId).toBeUndefined();
    expect(update().unreadChapters).toEqual([]);
    expect(useUpdateStore.getState().getUnreadCount()).toBe(0);
  });

  it("reading a notice never marks all earlier releases read", async () => {
    await seed();
    const history = useHistoryStore.getState();
    history.upsertHistory({ ...library, mangaTitle: "Komik", chapterId: "c99", chapterNumber: 99, readAt: Date.now() });
    history.markChapterProgress("s", "m", "c99", 1, 1, 100);
    expect(update().unreadChapters).toEqual([[null, 10]]);
    await scan();
    expect(update().unreadChapters).toEqual([[null, 10]]);
  });
});
