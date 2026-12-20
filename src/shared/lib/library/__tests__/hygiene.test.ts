import { describe, expect, it, vi } from "vitest";
import { combinedFolders, furthestChapter, mergeLibraryEntries, scanLibrary } from "../hygiene";
import { createEmptyLibraryIdentityOverlay, mergeClustersInOverlay, splitMemberInOverlay } from "../../library-identity-overlay";
import { getLibrarySourceProgress } from "../../library-identity";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import type { SourceHealth } from "@/shared/store/source-health-store";

const push = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/sync-utils", () => ({ pushLibraryItem: push }));
const now = Date.parse("2026-11-04");
const overlay = createEmptyLibraryIdentityOverlay();
const online: SourceHealth = { status: "online", lastSuccessAt: now, latencyMs: 110, consecutiveFailures: 0 };
const offline: SourceHealth = { ...online, status: "offline", lastErrorAt: now, consecutiveFailures: 3 };
const a: LibraryItem = {
  id: "a", title: "Title", sourceId: "one", mangaId: "x", addedAt: "2026-10-01", updatedAt: "2026-10-01",
  lastReadChapterId: "opaque-a", lastReadChapterTitle: "Ch. 45.5", lastReadAt: "2026-10-01",
};
const b: LibraryItem = {
  ...a, id: "b", sourceId: "two", mangaId: "y", lastReadChapterId: "opaque-b", lastReadChapterTitle: "Chapter 8",
  lastReadAt: "2026-11-02", savedTitleAliases: ["old-b"],
};
const mappings = [a, b].map(({ sourceId, mangaId }) => ({ canonicalId: "same", sourceId, mangaId }));
const health = { one: offline, two: online };
const available = () => true;
const [proposal] = scanLibrary([a, b], mappings, health, overlay, available, now);

describe("canonical library hygiene", () => {
  it("keeps the healthiest mirror, furthest numeric progress and union of all folder keys", () => {
    const before = { a, b };
    const result = mergeLibraryEntries(before, proposal, now)!;
    expect(Object.keys(result.items)).toEqual(["b"]);
    expect(result.item).toMatchObject({
      id: "b", canonicalId: "same", primarySourceId: "two", lastReadChapter: 45.5,
      lastReadChapterId: "opaque-b", savedTitleAliases: ["a", "old-b"],
    });
    expect(getLibrarySourceProgress(result.item, "one", "x")).toMatchObject({
      lastReadChapterId: "opaque-a", lastReadChapterTitle: "Ch. 45.5",
    });
    expect(combinedFolders([result.item], { a: ["F"], "old-b": ["G"], "one::x": ["F", "H"], b: ["I"] }).sort())
      .toEqual(["F", "G", "H", "I"]);
    expect(Object.keys(before)).toEqual(["a", "b"]);
    expect(mergeLibraryEntries(result.items, proposal, now)).toBeNull();
  });

  it("keeps alternate progress separate on migration to a new, working target", () => {
    const [move] = scanLibrary([a], mappings, health, overlay, available, now);
    const { item } = mergeLibraryEntries({ a }, move, now)!;
    expect(item).toMatchObject({ id: "a", primarySourceId: "two", primaryMangaId: "y", lastReadChapter: 45.5 });
    expect(item.lastReadChapterId).toBeUndefined();
    expect(getLibrarySourceProgress(item, "one", "x").lastReadChapterId).toBe("opaque-a");
    expect(scanLibrary([item], mappings, health, overlay, available, now)).toEqual([]);
  });

  it("uses local canonical IDs without lookup and prefers lower latency at equal rank", () => {
    const [merge] = scanLibrary([a, b].map((entry) => ({ ...entry, canonicalId: "known" })), [],
      { one: online, two: { ...online, latencyMs: 80 } }, overlay, available, now);
    expect(merge.target.sourceId).toBe("two");
    expect(furthestChapter([{ ...a, highestMilestoneChapterTitle: "Chapter 52" }, b])).toBe(52);
    expect(furthestChapter([{ ...a, lastReadChapterTitle: "Vol 8 Ch. 70" }])).toBeUndefined();
  });

  it("does not merge by name, across conflicting IDs, rejected pairs, or ambiguous editions", () => {
    expect(scanLibrary([a, b], [], {}, overlay, available, now)).toEqual([]);
    expect(scanLibrary([a, { ...b, canonicalId: "different" }], mappings, {}, overlay, available, now)).toEqual([]);
    expect(scanLibrary([{ ...a, canonicalWorkId: "A" }, { ...b, canonicalWorkId: "B" }], mappings, {}, overlay, available, now)).toEqual([]);
    const split = splitMemberInOverlay(overlay, mappings, mappings[0]);
    expect(scanLibrary([a, b], mappings, health, split, available, now)).toEqual([]);
    expect(scanLibrary([a], [...mappings, { ...mappings[1], mangaId: "other" }], health, overlay, available, now)).toEqual([]);
    expect(scanLibrary([a, { ...b, isNsfw: true }], mappings, health, overlay, available, now)).toEqual([]);
  });

  it("never offers unavailable, unverified or stale migrations", () => {
    for (const target of [offline, { ...online, status: "unknown" as const }, { ...online, lastSuccessAt: now - 300_001 }]) {
      expect(scanLibrary([a], mappings, { one: offline, two: target }, overlay, available, now)).toEqual([]);
    }
    expect(scanLibrary([a], mappings, health, overlay, () => false, now)).toEqual([]);
    expect(scanLibrary([a], mappings, health, overlay, available, now + 300_001)).toEqual([]);
  });

  it("does not bypass an identity conflict through a third mirror or override a manual merge", () => {
    const third = { sourceId: "three", mangaId: "z", canonicalId: "same" };
    expect(scanLibrary([a, { ...b, canonicalId: "different" }], [...mappings, third],
      { ...health, three: online }, overlay, available, now)).toEqual([]);
    expect(scanLibrary([a], [...mappings, { ...mappings[1], canonicalId: "other" }],
      health, overlay, available, now)).toEqual([]);
    const manual = mergeClustersInOverlay(overlay, [a], [b], a);
    if (!("overlay" in manual)) throw new Error(manual.blockedReason);
    expect(scanLibrary([a, b], mappings, health, manual.overlay, available, now)).toEqual([]);
  });

  it("rolls back the entire merge if the existing library sync fails", async () => {
    useLibraryStore.setState({ items: { a, b } });
    push.mockRejectedValueOnce(new Error("offline"));
    expect(await useLibraryStore.getState().applyHygiene(proposal)).toBeNull();
    expect(useLibraryStore.getState().items).toEqual({ a, b });
    expect(push).toHaveBeenCalledTimes(1);
  });
});
