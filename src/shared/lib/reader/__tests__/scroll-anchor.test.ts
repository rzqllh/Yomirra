import { afterEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "@/shared/store/history-store";
import { compactHistoryItem } from "@/shared/lib/history-retention";
import { historyItemBackupSchema } from "@/shared/lib/backup-schema";
import { measureScrollAnchor, restoreScrollAnchor, validRatio } from "../scroll-anchor";

const item = { sourceId: "shinigami", mangaId: "m", chapterId: "c", mangaTitle: "Title", readAt: 1 };
const key = "shinigami::m::c";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("panel resume", () => {
  it("captures the viewport center on the real page index", () => {
    expect(measureScrollAnchor("c", 10, { top: -600, height: 4000 }, 800))
      .toEqual({ chapterId: "c", imageIndex: 10, offsetRatio: 0.25 });
    expect(measureScrollAnchor("c", 10, { top: -600, height: 0 }, 800)).toBeUndefined();
    for (const ratio of [-1, 1.1, Infinity, NaN, null, "0.2"]) expect(validRatio(ratio)).toBe(false);
  });

  it("preserves positions across metadata, retention and backup but clears them in paged mode", () => {
    const store = useHistoryStore.getState();
    useHistoryStore.setState({ items: { [key]: item } });
    store.saveProgress("shinigami", "m", "c", 10, 600, 0.25);
    store.upsertHistory({ ...item, readAt: Date.now() });
    const saved = compactHistoryItem(useHistoryStore.getState().items[key]);
    expect(historyItemBackupSchema.parse(saved)).toMatchObject({ chapterId: "c", pageIndex: 10, offsetRatio: 0.25 });
    expect(historyItemBackupSchema.safeParse({ ...saved, offsetRatio: 3 }).success).toBe(false);
    store.saveProgress("shinigami", "m", "c", 20, null);
    expect(useHistoryStore.getState().items[key].offsetRatio).toBeUndefined();
  });

  it("waits for the target decode and stops correcting after user input", async () => {
    vi.useFakeTimers();
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const done = vi.fn();
    const target = document.createElement("div");
    target.className = "reader-page-container";
    target.dataset.pageIndex = "0";
    document.body.append(target);
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 120, 320, 3000));
    const stop = restoreScrollAnchor(document.body, { chapterId: "c", imageIndex: 0, offsetRatio: 0.5 }, done);
    await vi.advanceTimersByTimeAsync(40);
    expect(scroll).not.toHaveBeenCalled();
    target.dataset.loadState = "decoded";
    await vi.advanceTimersByTimeAsync(40);
    expect(scroll).toHaveBeenCalledWith({ top: 1220, behavior: "instant" });
    window.dispatchEvent(new Event("touchstart"));
    target.style.height = "500px";
    await vi.advanceTimersByTimeAsync(8100);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledTimes(1);
    stop?.();
  });
});
