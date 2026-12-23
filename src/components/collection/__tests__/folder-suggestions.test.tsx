import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/shared/api-client";
import { captureFolderOwner, folderCandidates, folderOverlap, type FolderResult } from "@/shared/lib/folder-suggestions";
import { bindLocalReadingOwner, invalidateLocalReadingOwner, rotateLocalDataOwnerEpoch } from "@/shared/lib/local-data-owner";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useFolderSuggestions } from "../folder-suggestions";

const notify = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/notify", () => ({ toast: Object.assign(notify, { info: notify }) }));
vi.mock("@/shared/hooks/use-nsfw-source-ids", () => ({
  useNsfwSourceIds: () => ({ status: "KNOWN", ids: new Set(["komiku"]) }),
}));
vi.mock("@/shared/lib/sync-utils", () => ({ pushLibraryItem: vi.fn(async () => undefined) }));

const item = (id: string): LibraryItem => ({
  id, mangaId: id, sourceId: "shinigami", title: "Komik " + id, addedAt: "2026-01-01", updatedAt: "2026-02-01",
  vibeTags: ["Murim", "Action"], userRating: 8,
});
const result: FolderResult = {
  ok: true, suggestions: [{ id: "item-1", rationale: "Aksi" }, { id: "item-2", rationale: "Sistem" }],
  folderSeedTags: ["Action"],
};
const folders = useCollectionStore.getState;
function Host() {
  const { suggest, dialog } = useFolderSuggestions();
  return <><button onClick={() => void suggest(folders().createCollection("Sistem"))}>Buat</button>{dialog}</>;
}

beforeEach(() => {
  bindLocalReadingOwner(null);
  folders().clearCollections();
  useLibraryStore.setState({ items: { a: item("a"), b: item("b") } });
  vi.restoreAllMocks();
  notify.mockClear();
});

describe("smart folders", () => {
  it("survives first guest binding but discards stale actions after switching back to the same account", () => {
    bindLocalReadingOwner(undefined);
    const current = captureFolderOwner();
    bindLocalReadingOwner(null);
    expect(current?.()).toBe(true);
    rotateLocalDataOwnerEpoch();
    bindLocalReadingOwner(null);
    expect(current?.()).toBe(false);
  });

  it("limits after excluding unsaved, explicit and excluded rows, sending no saved identifiers or ratings", () => {
    const { items, keys } = folderCandidates({
      removed: { ...item("removed"), isBookmarked: false }, adult: { ...item("adult"), isNsfw: true },
      other: item("other"), ...Object.fromEntries(Array.from({ length: 209 }, (_, i) => ["k" + i, item("k" + i)])),
    }, (entry) => entry.id === "other");
    expect(items).toHaveLength(200);
    expect(items[0]).toEqual({ id: "item-1", title: "Komik k0", vibeTags: ["murim", "action"] });
    expect(keys.get("item-200")).toBe("k199");
  });

  it("uses normalized Jaccard overlap with no empty-set matches", () => {
    expect(folderOverlap([], [])).toBe(0);
    expect(folderOverlap(["A", "a", "New World"], ["new_world", "B"])).toBeCloseTo(1 / 3);
    expect(folderOverlap(["regresi"], ["sistem"])).toBe(0);
  });

  it("unions only selected, still saved titles and removes local seeds with their folder", async () => {
    useLibraryStore.setState(({ items }) => ({ items: { ...items, c: { ...item("c"), sourceId: "komiku" } } }));
    const old = folders().createCollection("Old");
    folders().addMangaToCollection("a", old.id);
    const request = vi.spyOn(apiClient, "suggestFolder").mockResolvedValue(result);
    render(<Host />);
    fireEvent.click(screen.getByText("Buat"));
    await screen.findByText("Aksi");
    const folder = folders().collections[1];
    fireEvent.click(screen.getByLabelText(/Komik b/));
    fireEvent.click(screen.getByLabelText(/Auto-suggest/));
    fireEvent.click(screen.getByText("Tambahkan (1)"));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0].items).toHaveLength(2);
    expect(folders().getMemberships("a")).toEqual([old.id, folder.id]);
    expect(folders().getMemberships("b")).toEqual([]);
    useLibraryStore.setState({ items: { b: { ...item("b"), isBookmarked: false } } });
    folders().applyFolderSuggestions(folder.id, ["a", "b", "missing"], ["action"]);
    expect(folders().membershipsByManga).toEqual({ a: [old.id, folder.id] });
    expect(folders().folderSeedTags[folder.id]).toEqual(["action"]);
    folders().deleteCollection(folder.id);
    expect(folders().folderSeedTags).toEqual({});
  });

  it.each(["fallback", "error", "switch", "delete"])("keeps the checklist closed on %s", async (reason) => {
    let resolve!: (value: FolderResult) => void;
    const pending = new Promise<FolderResult>((done) => { resolve = done; });
    const request = vi.spyOn(apiClient, "suggestFolder");
    if (reason === "error") request.mockRejectedValue(new Error("offline"));
    else request.mockReturnValue(pending);
    render(<Host />);
    fireEvent.click(screen.getByText("Buat"));
    expect(folders().collections).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
    if (reason === "switch") invalidateLocalReadingOwner();
    if (reason === "delete") folders().deleteCollection(folders().collections[0].id);
    await act(async () => resolve(reason === "fallback" ? { ok: false, fallback: true } : result));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(folders().membershipsByManga).toEqual({});
  });

  it("offers future matches locally and rechecks the owner when the toast is accepted", async () => {
    const request = vi.spyOn(apiClient, "suggestFolder");
    const folder = folders().createCollection("Sistem");
    folders().applyFolderSuggestions(folder.id, [], ["murim"]);
    useLibraryStore.getState().addToLibrary(item("new"));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(folders().getMemberships("new")).toEqual([]);
    notify.mock.calls[0][1].action.onClick();
    expect(folders().getMemberships("new")).toEqual([folder.id]);
    useLibraryStore.getState().addToLibrary(item("later"));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    invalidateLocalReadingOwner();
    notify.mock.calls[1][1].action.onClick();
    expect(folders().getMemberships("later")).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });
});
