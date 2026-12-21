import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_SOURCE_MANIFESTS } from "@/server/lib/sources/manifests";
import { apiClient } from "@/shared/api-client";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useUpdateStore } from "@/shared/store/update-store";
import { setIncognito } from "@/shared/store/incognito-store";
import { scanLibraryUpdates } from "../update-checker";
import { UpdateQueue, UPDATE_RPM } from "../update-queue";
import { afterCompletion, chapterBacklog, unreadCount } from "../unread-chapters";

vi.mock("@/shared/api-client", () => ({ apiClient: { getChapters: vi.fn(), getDetail: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
  setIncognito(false);
  useLibraryStore.setState({ items: {} });
  useHistoryStore.setState({ items: {} });
  useUpdateStore.setState({ items: {} });
  vi.resetAllMocks();
});

const saved = { id: "work", title: "Komik", sourceId: "s", mangaId: "m", coverUrl: "/cover.png",
  addedAt: "2026-01-01", updatedAt: "2026-01-01" };
const chapter = (n: number) => ({ id: "id-" + n, mangaId: "m", number: n, title: "Chapter " + n, date: "" });

describe("source update queue", () => {
  it("shares two slots per source and three overall, skips blocked sources and drops aborted work", async () => {
    const queue = new UpdateQueue();
    const gate = Promise.withResolvers<void>();
    const load = vi.fn(() => gate.promise);
    const controller = new AbortController();
    const first = [queue.run("s", load), queue.run("s", load)];
    const cancelled = queue.run("s", load, controller.signal);
    const other = vi.fn(() => gate.promise);
    const second = [queue.run("t", other), queue.run("t", other)];
    expect(load).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    gate.resolve();
    await Promise.all([...first, ...second]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(2);
  });

  it("enforces every manifest ceiling on a rolling minute and releases failed jobs", async () => {
    vi.useFakeTimers();
    for (const source of BUILT_IN_SOURCE_MANIFESTS) expect(UPDATE_RPM).toBeLessThanOrEqual(source.rateLimitRpm);
    const queue = new UpdateQueue();
    await expect(queue.run("s", async () => { throw new Error("down"); })).rejects.toThrow("down");
    const load = vi.fn(async () => 1);
    const batch = Promise.all(Array.from({ length: UPDATE_RPM }, () => queue.run("s", load)));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(load).toHaveBeenCalledTimes(UPDATE_RPM - 1);
    await queue.run("t", async () => 1);
    await vi.advanceTimersByTimeAsync(1);
    await batch;
    expect(load).toHaveBeenCalledTimes(UPDATE_RPM);
  });

  it("routes overlapping scans, healing requests and mirrors through the same capacity", async () => {
    useLibraryStore.setState({ items: Object.fromEntries(Array.from({ length: 4 }, (_, i) =>
      [String(i), { ...saved, id: String(i), mangaId: String(i), coverUrl: "", isBookmarked: i !== 3,
        linkedSources: [{ sourceId: "b", mangaId: String(i), addedAt: 1, matchConfidence: "CONFIRMED" }] }])) });
    const active = new Map<string, number>();
    const peaks = new Map<string, number>();
    async function observe(source: string) {
      const n = (active.get(source) ?? 0) + 1;
      active.set(source, n);
      peaks.set(source, Math.max(n, peaks.get(source) ?? 0));
      await new Promise(resolve => setTimeout(resolve, 2));
      active.set(source, active.get(source)! - 1);
    }
    vi.mocked(apiClient.getChapters).mockImplementation(async source => { await observe(source); return []; });
    vi.mocked(apiClient.getDetail).mockImplementation(async source => { await observe(source); throw new Error("cover"); });
    const scans = await Promise.all([scanLibraryUpdates(), scanLibraryUpdates()]);
    expect(scans.map(result => result.totalScanned)).toEqual([3, 3]);
    expect(peaks.get("s")).toBe(2);
    expect(peaks.get("b")).toBeLessThanOrEqual(2);
    expect(apiClient.getChapters).toHaveBeenCalledTimes(12);
    expect(apiClient.getDetail).toHaveBeenCalledTimes(6);
  });
});

describe("chapter backlog", () => {
  it("counts distinct available numbers and advances on verified completion only", async () => {
    useLibraryStore.setState({ items: { work: saved } });
    vi.mocked(apiClient.getChapters).mockResolvedValue([chapter(1), chapter(3), chapter(3.5), chapter(3.5),
      { ...chapter(4), isLocked: true }, { ...chapter(5), mangaId: "other" }]);
    const count = () => unreadCount(useUpdateStore.getState().items.work);
    expect((await scanLibraryUpdates()).updatesDetected).toBe(0);
    expect(count()).toBe(3);
    const h = useHistoryStore.getState();
    h.upsertHistory({ ...saved, mangaTitle: saved.title, chapterId: "id-3", chapterNumber: 3, readAt: Date.now() });
    h.saveProgress("s", "m", "id-3", 2, 0, 0.8);
    h.markChapterProgress("s", "m", "id-3", 3, 10);
    expect(count()).toBe(3);
    setIncognito(true);
    h.markChapterProgress("s", "m", "id-3", 10, 10);
    expect(count()).toBe(3);
    setIncognito(false);
    h.markChapterProgress("s", "m", "id-3", 10, 10);
    expect(count()).toBe(1);
    useUpdateStore.getState().markAllAsSeen();
    await scanLibraryUpdates({ forceRefresh: true });
    expect(count()).toBe(1);
    vi.mocked(apiClient.getChapters).mockResolvedValueOnce([chapter(3)]);
    await scanLibraryUpdates({ forceRefresh: true });
    expect(count()).toBe(1);
    h.upsertHistory({ ...saved, mangaTitle: saved.title, chapterId: "id-3.5", chapterNumber: 3.5, readAt: Date.now() });
    h.markChapterProgress("s", "m", "id-3.5", 10, 10);
    expect(count()).toBe(0);
  });

  it("uses completed history at first scan and isolates volume-local numbers", () => {
    const backlog = chapterBacklog([[2, 1], [1, 45], [1, 45]], [saved], [
      { ...saved, mangaTitle: "Komik", chapterId: "a", readAt: 1, progressPercent: 100, chapterTitle: "Vol. 1 Chapter 45" },
    ]);
    const row = { ...saved, ...backlog, mangaTitle: "Komik", latestChapterVolume: 2 };
    expect(row.unreadChapters).toEqual([[2, 1]]);
    expect(afterCompletion(row, [null, 99])).toBe(row);
    expect(unreadCount(afterCompletion(row, [2, 1]))).toBe(0);
  });
});
