import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useDownloadStore, type DownloadChapter } from "@/shared/store/download-store";
import { useUpdateStore } from "@/shared/store/update-store";
import { groupVerifiedCatalogEntries } from "../../canonical-identity";
import { LOCAL_DATA_OWNER_EPOCH_KEY } from "../../local-data-owner";
import { applyBulk } from "../bulk";
import { librarySort, libraryFilters, filterLibrary, sortLibrary, splitLegacyLibrarySort, type LibrarySort } from "../sorting";

const date = "2026-01-01";
const entries: LibraryItem[] = ["a", "b", "c"].map((id) => ({
  id, title: id, sourceId: "src", mangaId: id, addedAt: date, updatedAt: date,
}));
const groups = groupVerifiedCatalogEntries(entries);
const selected = groups.slice(0, 2);
const folders = ["one", "two", "three"].map((id, sortOrder) => ({ id, name: id, sortOrder, createdAt: date, updatedAt: date }));
const memberships = { a: ["one", "two"], "src::b": ["two"], c: ["one"] };
const updates = Object.fromEntries(entries.map(({ mangaId, sourceId }, i) => [mangaId, {
  mangaId, sourceId, mangaTitle: mangaId, latestChapterId: "x", latestChapterNumber: [9, 12, 11][i],
  lastKnownChapterNumber: 8, detectedAt: "2026-01-0" + (i + 1), seenAt: i === 2 ? date : undefined,
}]));
const downloads = Object.fromEntries(entries.map(({ sourceId, mangaId }) => {
  const id = "src::" + mangaId + "::x";
  const item: DownloadChapter = {
    id, status: "downloaded", sourceId, mangaId, mangaTitle: mangaId, chapterId: "x", chapterTitle: "Chapter 1",
    createdAt: 100, updatedAt: 100, pages: [], progress: 100, totalPages: 1, downloadedPages: 1,
  };
  return [id, item];
}));

beforeEach(() => {
  useLibraryStore.setState({ items: Object.fromEntries(entries.map((entry) => [entry.id, entry])) });
  useCollectionStore.setState({ collections: folders, membershipsByManga: memberships, readingStatusByManga: { a: "completed" } });
  useUpdateStore.setState({ items: updates });
  useDownloadStore.setState({ downloads });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(LOCAL_DATA_OWNER_EPOCH_KEY);
});

describe("atomic library actions", () => {
  it("moves the entire selection once and restores exact multi-folder and legacy memberships", async () => {
    const changes = vi.fn();
    const unsubscribe = useCollectionStore.subscribe(changes);
    try {
      const undo = await applyBulk(selected, { kind: "move", folder: "three" });
      expect(useCollectionStore.getState().membershipsByManga).toEqual({ a: ["three"], b: ["three"], c: ["one"] });
      expect(changes).toHaveBeenCalledTimes(1);
      await undo();
      expect(changes).toHaveBeenCalledTimes(2);
      expect(useCollectionStore.getState().membershipsByManga).toEqual(memberships);
    } finally { unsubscribe(); }
  });

  it("restores present and absent statuses, retaining unrelated edits", async () => {
    const undo = await applyBulk(selected, { kind: "status", status: "on-hold" });
    expect(useCollectionStore.getState().readingStatusByManga).toEqual({ a: "on-hold", b: "on-hold" });
    useCollectionStore.getState().setReadingStatus("c", "reading");
    await undo();
    expect(useCollectionStore.getState().readingStatusByManga).toEqual({ a: "completed", c: "reading" });
  });

  it("rejects stale selections, missing folders and cross-owner undo without partial writes", async () => {
    await expect(applyBulk(selected, { kind: "move", folder: "gone" })).rejects.toThrow();
    expect(useCollectionStore.getState().membershipsByManga).toEqual(memberships);
    const undo = await applyBulk(selected, { kind: "status", status: "reading" });
    localStorage.setItem(LOCAL_DATA_OWNER_EPOCH_KEY, "another");
    await expect(Promise.resolve().then(undo)).rejects.toThrow();
    expect(useCollectionStore.getState().readingStatusByManga).toEqual({ a: "reading", b: "reading" });
    useLibraryStore.setState({ items: { a: entries[0] } });
    await expect(applyBulk(selected, { kind: "read" })).rejects.toThrow();
    expect(useUpdateStore.getState().items).toEqual(updates);
  });

  it("marks read and unread without changing cursors or inventing chapter IDs", async () => {
    const undo = await applyBulk(selected, { kind: "read" });
    expect(useUpdateStore.getState().items.a.seenAt).toBeTruthy();
    expect(useUpdateStore.getState().items.b.seenAt).toBeTruthy();
    await undo();
    expect(useUpdateStore.getState().items).toEqual(updates);
    useUpdateStore.setState({ items: { c: updates.c } });
    const restore = await applyBulk(groups, { kind: "unread" });
    expect(useUpdateStore.getState().items.a.latestChapterId).toBeUndefined();
    expect(useUpdateStore.getState().items.a.manualUnread).toBe(true);
    expect(useUpdateStore.getState().items.c.seenAt).toBeUndefined();
    await restore();
    expect(useUpdateStore.getState().items).toEqual({ c: updates.c });
  });

  it("does not partially undo over a newer release", async () => {
    const undo = await applyBulk(selected, { kind: "read" });
    useUpdateStore.getState().upsertUpdate({ ...updates.b, savedTitleId: "b", latestChapterId: "new" });
    await expect(Promise.resolve().then(undo)).rejects.toThrow();
    expect(useUpdateStore.getState().items.a.seenAt).toBeTruthy();
    expect(useUpdateStore.getState().items.b.latestChapterId).toBe("new");
  });

  it.each([true, false])("preserves other offline titles and restores every byte (failure=%s)", async (fail) => {
    const pages = new Map(Object.keys(downloads).map((id) =>
      [new Request("https://app.test/offline-images/" + id + "/0"), new Response(id)]));
    const cache = {
      keys: async () => [...pages.keys()],
      match: async (req: Request) => pages.get(req)?.clone(),
      delete: async (req: Request) => {
        if (fail && req.url.includes("::b::")) throw new Error("offline");
        return pages.delete(req);
      },
      put: async (req: Request, response: Response) => { pages.set(req, response); },
    };
    vi.stubGlobal("caches", { open: async () => cache });
    if (fail) await expect(applyBulk(selected, { kind: "offline" })).rejects.toThrow("offline");
    else {
      const undo = await applyBulk(selected, { kind: "offline" });
      expect([...pages.keys()].map((req) => req.url)).toEqual(["https://app.test/offline-images/src::c::x/0"]);
      expect(Object.keys(useDownloadStore.getState().downloads)).toEqual(["src::c::x"]);
      await undo();
    }
    expect(useDownloadStore.getState().downloads).toEqual(downloads);
    expect((await Promise.all([...pages.values()].map((response) => response.text()))).sort()).toEqual(Object.keys(downloads));
  });
});

it("sorts by genuine orders only: release and activity", () => {
  const activity = { last: { sourceId: "src", mangaId: "a", mangaTitle: "a", chapterId: "x", readAt: 12 } };
  function order(sort: LibrarySort) {
    return sortLibrary([...entries], groups, sort, updates, activity).map((entry) => entry.id);
  }
  expect(order("release")).toEqual(["c", "b", "a"]);
  expect(order("activity")).toEqual(["a", "b", "c"]);
  expect(order("title")).toEqual(["a", "b", "c"]);
  expect(librarySort("invalid")).toBe("updatedAt");
});

it("filters unread, completed and offline titles and composes them with AND", () => {
  const only = (...filters: Parameters<typeof libraryFilters>[0][]) => filterLibrary(
    [...entries], groups, libraryFilters(filters), { b: "completed" }, updates, {},
    { c: downloads["src::c::x"] },
  ).map((entry) => entry.id);
  expect(only("unread")).toEqual(["a", "b"]);
  expect(only("completed")).toEqual(["b"]);
  expect(only("offline")).toEqual(["c"]);
  expect(only("unread", "completed")).toEqual(["b"]);
  expect(only("unread", "offline")).toEqual([]);
  expect(only()).toEqual(["a", "b", "c"]);
});

it("maps legacy filter-like sort values to a filter plus a safe default sort", () => {
  expect(splitLegacyLibrarySort("unread")).toEqual({ sort: "updatedAt", filters: ["unread"] });
  expect(splitLegacyLibrarySort("completed")).toEqual({ sort: "updatedAt", filters: ["completed"] });
  expect(splitLegacyLibrarySort("offline")).toEqual({ sort: "updatedAt", filters: ["offline"] });
  expect(splitLegacyLibrarySort("title")).toEqual({ sort: "title", filters: [] });
  expect(splitLegacyLibrarySort(42)).toEqual({ sort: "updatedAt", filters: [] });
  expect(libraryFilters(["offline", "bogus", "unread", "offline"])).toEqual(["unread", "offline"]);
  expect(libraryFilters("unread")).toEqual([]);
});
