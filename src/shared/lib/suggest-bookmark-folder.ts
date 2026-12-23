import { toast } from "@/shared/lib/notify";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { captureFolderOwner, folderOverlap } from "./folder-suggestions";
import { libraryItemKey } from "./library-identity";

export function suggestBookmarkFolder(item: LibraryItem) {
  if (!item.vibeTags?.length || item.isNsfw) return;
  const key = libraryItemKey(item);
  const state = useCollectionStore.getState();
  const memberships = state.getMemberships(key);
  const [best] = state.collections
    .filter((folder) => !memberships.includes(folder.id) && state.folderSeedTags[folder.id]?.length)
    .map((folder) => ({ folder, score: folderOverlap(item.vibeTags!, state.folderSeedTags[folder.id]) }))
    .sort((a, b) => b.score - a.score);
  if (!best || best.score < 1 / 3) return;
  const { id, name } = best.folder;
  const sameOwner = captureFolderOwner();
  if (!sameOwner) return;
  toast.info("Tambahkan ke koleksi?", { description: `${item.title} ke ${name}.`,
    action: { label: "Tambahkan", onClick: () => {
      const current = useCollectionStore.getState();
      const saved = useLibraryStore.getState().items[key];
      if (!sameOwner() ||
          !saved || saved.isBookmarked === false || saved.isNsfw || !current.folderSeedTags[id]?.length ||
          folderOverlap(saved.vibeTags ?? [], current.folderSeedTags[id]) < 1 / 3 ||
          !current.collections.some((c) => c.id === id && c.name === name)) return;
      current.addMangaToCollection(key, id);
    } },
  });
}
