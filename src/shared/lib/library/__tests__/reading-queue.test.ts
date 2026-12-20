import { describe, expect, it } from "vitest";
import { useCollectionStore } from "@/shared/store/collection-store";
import type { LibraryItem } from "@/shared/store/library-store";
import { resolveContinueReadingWorks } from "../../work-resolution";
import { cleanupPeriod, staleReading } from "../reading-queue";

const now = Date.parse("2026-12-01T12:00:00Z");
const ago = (days: number) => now - days * 86_400_000;
const item: LibraryItem = {
  id: "saved", title: "Bulan", sourceId: "shinigami", mangaId: "bulan", savedTitleAliases: ["previous"],
  lastReadAt: new Date(ago(61)).toISOString(), addedAt: "2026-04-01", updatedAt: "2026-06-01",
};
const groups = [{ members: [item] }];
const status = { saved: "reading" } as const;

describe("reading cleanup", () => {
  it.each([59, 60, 61])("requires strictly more than 60 full days at day %i", (days) => {
    const member = { ...item, lastReadAt: new Date(ago(days)).toISOString() };
    expect(staleReading([{ members: [member] }], [], status, 60, now)).toEqual(days === 61 ? [["saved"]] : []);
  });

  it("uses the chosen period, falls back to 60 and skips unknown times and non-reading statuses", () => {
    expect(cleanupPeriod(NaN)).toBe(60);
    expect(cleanupPeriod(-1)).toBe(60);
    expect(staleReading(groups, [], status, 90, now)).toEqual([]);
    expect(staleReading(groups, [], status, 30, now)).toEqual([["saved"]]);
    for (const lastReadAt of [undefined, "invalid", new Date(now + 100).toISOString()]) {
      expect(staleReading([{ members: [{ ...item, lastReadAt }] }], [], status, 60, now)).toEqual([]);
    }
    for (const value of ["completed", "dropped", "plan-to-read", "on-hold"] as const) {
      expect(staleReading(groups, [], { saved: value }, 60, now)).toEqual([]);
      expect(staleReading(groups, [], { ...status, previous: value }, 60, now)).toEqual([]);
    }
  });

  it("considers recent mirror progress and history, and counts every work only once", () => {
    const history = [{ preferenceAliases: ["previous"], latestReadAt: ago(1) }];
    expect(staleReading(groups, history, status, 60, now)).toEqual([]);
    const progressBySource = { other: { lastReadAt: new Date(ago(2)).toISOString() } };
    expect(staleReading([{ members: [{ ...item, progressBySource }] }], [], status, 60, now)).toEqual([]);
    expect(staleReading(groups, [
      { preferenceAliases: ["previous"], latestReadAt: ago(61) },
      { preferenceAliases: ["another"], latestReadAt: ago(90) },
    ], { ...status, previous: "reading", another: "reading" }, 60, now)).toEqual([["saved", "previous"], ["another"]]);
  });

  it("changes all statuses together and undoes only those not edited since", () => {
    const initial = { ...status, previous: "reading", other: "completed" } as const;
    useCollectionStore.setState({ readingStatusByManga: initial });
    const change = useCollectionStore.getState().changeReadingStatuses;
    const updates: string[][] = [];
    const unsubscribe = useCollectionStore.subscribe((state) => updates.push(Object.values(state.readingStatusByManga)));
    try {
      const changed = change(["saved", "previous", "saved", "other"], "reading", "on-hold");
      expect(updates).toEqual([["on-hold", "on-hold", "completed"]]);
      expect(change(changed, "on-hold", "reading")).toEqual(["saved", "previous"]);
      expect(useCollectionStore.getState().readingStatusByManga).toEqual(initial);
      change(changed, "reading", "on-hold");
      change(["previous"], "on-hold", "completed");
      expect(change(changed, "on-hold", "reading")).toEqual(["saved"]);
      expect(useCollectionStore.getState().readingStatusByManga.previous).toBe("completed");
    } finally {
      unsubscribe();
      useCollectionStore.setState({ readingStatusByManga: {} });
    }
  });

  it("hides held titles from Home across saved and legacy keys without deleting history", () => {
    const chapter = { sourceId: "shinigami", mangaId: "bulan", mangaTitle: "Bulan", chapterId: "1", readAt: ago(61) };
    const options = {
      rawHistoryItems: [chapter], historyItemsMap: { chapter }, savedLibraryMap: { saved: item },
      perTitlePrefs: {}, disabledSourceIds: [], hideNsfw: false, nsfwStatus: "KNOWN" as const, nsfwSourceIds: new Set<string>(),
    };
    for (const key of ["saved", "previous", "shinigami::bulan"]) {
      expect(resolveContinueReadingWorks({ ...options, readingStatusByManga: { [key]: "on-hold" } })).toEqual([]);
    }
    expect(resolveContinueReadingWorks({ ...options, readingStatusByManga: status })).toHaveLength(1);
    expect(options.historyItemsMap.chapter).toEqual(chapter);
  });
});
