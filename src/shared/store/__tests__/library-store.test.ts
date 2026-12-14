import { describe, it, expect, beforeEach, vi } from "vitest";
import { useLibraryStore } from "../library-store";
import { deleteLibraryItem, pushLibraryItem } from "@/shared/lib/sync-utils";
import { clearLocalDataOwnerUid, setLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { getLibrarySourceProgress } from "@/shared/lib/library-identity";
import { useCollectionStore } from "../collection-store";

vi.mock("@/shared/lib/sync-utils", () => ({
  pushLibraryItem: vi.fn().mockResolvedValue(undefined),
  deleteLibraryItem: vi.fn().mockResolvedValue(undefined),
  pushCustomCollections: vi.fn().mockResolvedValue(undefined),
}));

describe("library-store Phase 1 Identity & Relinking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearLocalDataOwnerUid();
    useLibraryStore.setState({ items: {} });
  });

  it("folds verified saves into the existing title and retains source-specific progress and memberships", () => {
    const first = { id: "original", sourceId: "source-a", mangaId: "one", title: "Work",
      addedAt: "2026-01-01", updatedAt: "2026-01-04", lastReadChapterId: "chapter-a" };
    const second = { id: "legacy-other", sourceId: "source-b", mangaId: "other", title: "Another title",
      addedAt: "2026-01-02", updatedAt: "2026-01-05", lastReadChapterId: "chapter-b" };
    useLibraryStore.setState({ items: { [first.id]: first, [second.id]: second } });
    useCollectionStore.setState({ membershipsByManga: {
      [first.id]: ["first"], [second.id]: ["second"], "source-b::other": ["third"],
    } });
    const store = useLibraryStore.getState();
    store.recordVerifiedCatalogIdentity('tracker:["anilist","123","manga"]', [first, second].map(({ sourceId, mangaId }) => ({ sourceId, mangaId })));
    expect(Object.keys(useLibraryStore.getState().items)).toEqual(["original"]);
    const saved = store.getLibraryItemById(second.id)!;
    expect(saved.id).toBe("original");
    expect(saved.primarySourceId).toBe("source-a");
    expect(saved.lastReadChapterId).toBe("chapter-a");
    expect(getLibrarySourceProgress(saved, second.sourceId, second.mangaId).lastReadChapterId).toBe("chapter-b");
    expect(useCollectionStore.getState().getMemberships(second.id)).toEqual(["first", "second", "third"]);
    useCollectionStore.getState().removeMangaFromCollection(first.id, "second");
    expect(useCollectionStore.getState().getMemberships(first.id)).toEqual(["first", "third"]);
    useCollectionStore.getState().clearCollections();
  });

  it("keeps similar works separate until the user confirms an alternate", () => {
    const base = { title: "Same title", author: "Same author", addedAt: "2026-01-01", updatedAt: "2026-01-01" };
    const store = useLibraryStore.getState();
    store.addToLibrary({ ...base, id: "a", sourceId: "a", mangaId: "a", lastReadChapterId: "chapter-a",
      linkedSources: [{ sourceId: "b", mangaId: "b", matchConfidence: "HIGH_CONFIDENCE", addedAt: 1 }] });
    store.addToLibrary({ ...base, id: "b", sourceId: "b", mangaId: "b", lastReadChapterId: "chapter-b" });
    expect(Object.keys(useLibraryStore.getState().items)).toEqual(["a", "b"]);
    expect(store.attachAlternateSource("a", "b", "b")).toBe(true);
    expect(store.getLibraryItemById("b")?.id).toBe("a");
    expect(store.getLibraryItem("b", "b")?.linkedSources?.[0].matchConfidence).toBe("CONFIRMED");
    expect(store.getLibraryItem("b", "b")?.lastReadChapterId).toBe("chapter-a");
    store.updateLibraryItem("b", "b", { lastReadChapterId: "chapter-b-2" });
    expect(store.getLibraryItemById("a")?.lastReadChapterId).toBe("chapter-a");
    expect(getLibrarySourceProgress(store.getLibraryItemById("a")!, "b", "b").lastReadChapterId).toBe("chapter-b-2");
  });

  it("deletes the cloud document using the saved title ID", async () => {
    useLibraryStore.setState({ items: {
      "saved-uuid": {
        id: "saved-uuid", sourceId: "mangadex", mangaId: "manga-1",
        title: "Test", addedAt: "2026-01-01", updatedAt: "2026-01-01",
      },
    } });

    useLibraryStore.getState().removeFromLibrary("mangadex", "manga-1");

    await vi.waitFor(() => expect(deleteLibraryItem).toHaveBeenCalledWith("mangadex", "manga-1", "saved-uuid", null));
    expect(useLibraryStore.getState().items).toEqual({});
  });

  it("restores local state when cloud deletion rejects", async () => {
    const item = {
      id: "saved-uuid", sourceId: "mangadex", mangaId: "manga-1",
      title: "Test", addedAt: "2026-01-01", updatedAt: "2026-01-01",
    };
    vi.mocked(deleteLibraryItem).mockRejectedValueOnce(new Error("Firebase is unavailable for deletion."));
    useLibraryStore.setState({ items: { "saved-uuid": item } });

    useLibraryStore.getState().removeFromLibrary("mangadex", "manga-1");
    await vi.waitFor(() => expect(useLibraryStore.getState().items["saved-uuid"]).toEqual(item));
  });

  it("never evicts or remotely deletes saved titles when Library exceeds 1,000 records", async () => {
    const items = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [
      `saved-${index}`,
      { id: `saved-${index}`, sourceId: "source", mangaId: `manga-${index}`, title: "Title", addedAt: "2026-01-01", updatedAt: "2026-01-01" },
    ]));
    useLibraryStore.setState({ items });

    useLibraryStore.getState().addToLibrary({
      id: "saved-new", sourceId: "source", mangaId: "manga-new", title: "New", addedAt: "2026-01-02", updatedAt: "2026-01-02",
    });

    expect(Object.keys(useLibraryStore.getState().items)).toHaveLength(1001);
    expect(useLibraryStore.getState().items["saved-0"]).toBeDefined();
    expect(deleteLibraryItem).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(pushLibraryItem).toHaveBeenCalled());
  });

  it("rolls back only the failed title and preserves concurrently saved unrelated titles", async () => {
    let failFirst: (error: Error) => void = () => { throw new Error("Deferred not initialized"); };
    vi.mocked(pushLibraryItem).mockImplementationOnce(() =>
      new Promise<void>((_, reject) => { failFirst = reject; })
    );
    useLibraryStore.getState().addToLibrary({
      id: "one", sourceId: "source", mangaId: "one", title: "One", addedAt: "2026-01-01", updatedAt: "2026-01-01",
    });
    await vi.waitFor(() => expect(pushLibraryItem).toHaveBeenCalledTimes(1));

    useLibraryStore.getState().addToLibrary({
      id: "two", sourceId: "source", mangaId: "two", title: "Two", addedAt: "2026-01-02", updatedAt: "2026-01-02",
    });
    failFirst(new Error("network down"));

    await vi.waitFor(() => {
      expect(useLibraryStore.getState().items.one).toBeUndefined();
      expect(useLibraryStore.getState().items.two?.title).toBe("Two");
    });
  });

  it("does not resurrect a removed title when the user saves it again before the failed delete settles", async () => {
    let failDelete: (error: Error) => void = () => { throw new Error("Deferred not initialized"); };
    vi.mocked(deleteLibraryItem).mockImplementationOnce(() =>
      new Promise<void>((_, reject) => { failDelete = reject; })
    );
    useLibraryStore.setState({ items: {
      saved: { id: "saved", sourceId: "source", mangaId: "manga", title: "Old", addedAt: "2026-01-01", updatedAt: "2026-01-01" },
    } });
    useLibraryStore.getState().removeFromLibrary("source", "manga");
    await vi.waitFor(() => expect(deleteLibraryItem).toHaveBeenCalledTimes(1));

    useLibraryStore.getState().addToLibrary({
      id: "saved", sourceId: "source", mangaId: "manga", title: "New", addedAt: "2026-01-02", updatedAt: "2026-01-02",
    });
    // The second write is queued behind the first for this saved-title identity.
    expect(pushLibraryItem).not.toHaveBeenCalled();
    failDelete(new Error("temporary failure"));
    await vi.waitFor(() => expect(pushLibraryItem).toHaveBeenCalledTimes(1));
    expect(useLibraryStore.getState().items.saved?.title).toBe("New");
  });

  it("does not let an earlier account's failed write roll back a different signed-in account", async () => {
    let rejectOwnerA: (error: Error) => void = () => {};
    vi.mocked(pushLibraryItem).mockImplementationOnce(() =>
      new Promise<void>((_, reject) => { rejectOwnerA = reject; })
    );
    setLocalDataOwnerUid("owner-A");
    useLibraryStore.getState().addToLibrary({
      id: "same-title", sourceId: "source", mangaId: "manga", title: "Owner A",
      addedAt: "2026-01-01", updatedAt: "2026-01-01",
    });
    await vi.waitFor(() => expect(pushLibraryItem).toHaveBeenCalledTimes(1));
    expect(pushLibraryItem).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Owner A" }), "owner-A"
    );

    setLocalDataOwnerUid("owner-B");
    useLibraryStore.setState({ items: {
      "same-title": {
        id: "same-title", sourceId: "source", mangaId: "manga", title: "Owner B",
        addedAt: "2026-01-02", updatedAt: "2026-01-02",
      },
    } });
    rejectOwnerA(new Error("Owner A session ended"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useLibraryStore.getState().items["same-title"]?.title).toBe("Owner B");
  });

  it("assigns SavedTitleId and initializes Phase 1 identity fields on new items", () => {
    useLibraryStore.getState().addToLibrary({
      sourceId: "mangadex",
      mangaId: "uuid-123",
      title: "Frieren",
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const items = Object.values(useLibraryStore.getState().items);
    expect(items.length).toBe(1);

    const item = items[0];
    expect(item.id).toBeDefined();
    expect(item.schemaVersion).toBe(2);
    expect(item.primarySourceId).toBe("mangadex");
    expect(item.primaryMangaId).toBe("uuid-123");
    expect(item.linkedSources).toEqual([]);
  });

  it("checks presence and resolves items via resolveBySourceRef", () => {
    useLibraryStore.getState().addToLibrary({
      sourceId: "mangadex",
      mangaId: "uuid-123",
      title: "Frieren",
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(useLibraryStore.getState().isInLibrary("mangadex", "uuid-123")).toBe(true);
    expect(useLibraryStore.getState().isInLibrary("komiku", "frieren")).toBe(false);

    const resolved = useLibraryStore.getState().resolveBySourceRef("mangadex", "uuid-123");
    expect(resolved).toBeDefined();
    expect(resolved?.title).toBe("Frieren");
  });

  it("relinks title to a new primary source and preserves old source as CONFIRMED in linkedSources", () => {
    useLibraryStore.getState().addToLibrary({
      sourceId: "mangadex",
      mangaId: "uuid-123",
      title: "Frieren",
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const originalItem = Object.values(useLibraryStore.getState().items)[0];
    const savedTitleId = originalItem.id!;

    // Relink to komiku
    useLibraryStore.getState().relinkTitle(savedTitleId, "komiku", "frieren-indo", {
      title: "Sousou no Frieren",
      coverUrl: "https://example.com/cover.jpg",
    });

    const updatedItem = useLibraryStore.getState().getLibraryItemById(savedTitleId);
    expect(updatedItem).toBeDefined();
    // SavedTitleId is immutable across relinks
    expect(updatedItem?.id).toBe(savedTitleId);
    expect(updatedItem?.primarySourceId).toBe("komiku");
    expect(updatedItem?.primaryMangaId).toBe("frieren-indo");
    expect(updatedItem?.title).toBe("Sousou no Frieren");
    expect(updatedItem?.coverUrl).toBe("https://example.com/cover.jpg");

    // Old source is preserved as CONFIRMED in linkedSources
    expect(updatedItem?.linkedSources?.length).toBe(1);
    expect(updatedItem?.linkedSources?.[0].sourceId).toBe("mangadex");
    expect(updatedItem?.linkedSources?.[0].mangaId).toBe("uuid-123");
    expect(updatedItem?.linkedSources?.[0].matchConfidence).toBe("CONFIRMED");

    // Can resolve item by old source ref as well
    const resolvedFromOld = useLibraryStore.getState().resolveBySourceRef("mangadex", "uuid-123");
    expect(resolvedFromOld?.id).toBe(savedTitleId);

    // Can resolve by new primary source ref
    const resolvedFromNew = useLibraryStore.getState().resolveBySourceRef("komiku", "frieren-indo");
    expect(resolvedFromNew?.id).toBe(savedTitleId);
  });
  it("never treats an unverified alternate source as bookmarked or deletes its separate record", () => {
    const now = new Date().toISOString();
    useLibraryStore.getState().addToLibrary({
      id: "title-a", sourceId: "mangadex", mangaId: "title-a",
      title: "Same title", addedAt: now, updatedAt: now,
      linkedSources: [{
        sourceId: "komiku", mangaId: "title-b", addedAt: Date.now(),
        matchConfidence: "HIGH_CONFIDENCE",
      }],
    });
    expect(useLibraryStore.getState().isInLibrary("komiku", "title-b")).toBe(false);
    expect(useLibraryStore.getState().resolveBySourceRef("komiku", "title-b")).toBeUndefined();

    useLibraryStore.getState().addToLibrary({
      id: "title-b", sourceId: "komiku", mangaId: "title-b",
      title: "Same title", addedAt: now, updatedAt: now,
    });
    expect(Object.keys(useLibraryStore.getState().items)).toHaveLength(2);
    useLibraryStore.getState().removeFromLibrary("mangadex", "title-a");
    expect(useLibraryStore.getState().isInLibrary("komiku", "title-b")).toBe(true);
  });

  it("treats linked providers as the same saved title", () => {
    useLibraryStore.getState().addToLibrary({
      id: "saved-frieren",
      sourceId: "mangadex",
      mangaId: "frieren-md",
      primarySourceId: "mangadex",
      primaryMangaId: "frieren-md",
      title: "Frieren",
      linkedSources: [
        {
          sourceId: "komiku",
          mangaId: "frieren-id",
          addedAt: Date.now(),
          matchConfidence: "CONFIRMED",
        },
      ],
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(useLibraryStore.getState().isInLibrary("komiku", "frieren-id")).toBe(true);
    expect(useLibraryStore.getState().getLibraryItem("komiku", "frieren-id")?.id).toBe("saved-frieren");

    useLibraryStore.getState().toggleLibrary({
      sourceId: "komiku",
      mangaId: "frieren-id",
      title: "Sousou no Frieren",
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(Object.keys(useLibraryStore.getState().items)).toHaveLength(0);
  });

  it("keeps only alternate providers in linkedSources after relink", () => {
    useLibraryStore.getState().addToLibrary({
      id: "saved-relink",
      sourceId: "mangadex",
      mangaId: "frieren-md",
      primarySourceId: "mangadex",
      primaryMangaId: "frieren-md",
      title: "Frieren",
      linkedSources: [
        {
          sourceId: "komiku",
          mangaId: "frieren-id",
          addedAt: Date.now(),
          matchConfidence: "CONFIRMED",
        },
      ],
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    useLibraryStore.getState().relinkTitle("saved-relink", "komiku", "frieren-id");

    const item = useLibraryStore.getState().getLibraryItemById("saved-relink");
    expect(item?.primarySourceId).toBe("komiku");
    expect(item?.linkedSources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: "mangadex", mangaId: "frieren-md" }),
      ])
    );
    expect(item?.linkedSources?.some((source) => source.sourceId === "komiku" && source.mangaId === "frieren-id")).toBe(false);
  });

  it("reuses equivalent Komiku II records idempotently while blocking ambiguous aliases", () => {
    useLibraryStore.getState().addToLibrary({
      id: "existing-komiku-doc",
      sourceId: "komiku-ii",
      mangaId: "901::synthetic-work",
      title: "Synthetic Work",
      coverUrl: "https://example.com/komiku.jpg",
      addedAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });

    expect(useLibraryStore.getState().isInLibrary("komiku-ii", "901")).toBe(true);
    expect(useLibraryStore.getState().isInLibrary("komiku-ii", "synthetic-work")).toBe(true);

    useLibraryStore.getState().addToLibrary({
      sourceId: "komiku-ii",
      mangaId: "901",
      title: "Synthetic Work",
      addedAt: "2026-02-01T00:00:00Z",
      updatedAt: "2026-02-01T00:00:00Z",
    });
    useLibraryStore.getState().updateLibraryItem("komiku-ii", "synthetic-work", {
      lastReadChapterId: "901::12",
      lastReadChapterTitle: "Chapter 12",
    });

    const items = Object.values(useLibraryStore.getState().items);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("existing-komiku-doc");
    expect(items[0].mangaId).toBe("901::synthetic-work");
    expect(items[0].lastReadChapterId).toBe("901::12");

    // Second compound sharing the same slug introduces ambiguity on slug lookup.
    useLibraryStore.getState().addToLibrary({
      id: "second-komiku-doc",
      sourceId: "komiku-ii",
      mangaId: "902::synthetic-work",
      title: "Synthetic Work II",
      addedAt: "2026-02-02T00:00:00Z",
      updatedAt: "2026-02-02T00:00:00Z",
    });
    expect(useLibraryStore.getState().getLibraryItem("komiku-ii", "synthetic-work")).toBeUndefined();
    expect(useLibraryStore.getState().getLibraryItem("komiku-ii", "901")?.id).toBe("existing-komiku-doc");
  });

});
