import type { LibraryItem } from "@/shared/store/library-store";
import { LOCAL_DATA_OWNER_EPOCH_KEY, readBoundLocalOwner } from "./local-data-owner";

// Initial guest binding changes the in-memory revision. Only a real scope
// switch rotates the persisted epoch, including a switch away and back.
export function captureFolderOwner() {
  try {
    const owner = readBoundLocalOwner();
    const epoch = localStorage.getItem(LOCAL_DATA_OWNER_EPOCH_KEY);
    return () => {
      try {
        return owner === readBoundLocalOwner() && epoch === localStorage.getItem(LOCAL_DATA_OWNER_EPOCH_KEY);
      } catch {
        return false;
      }
    };
  } catch {
    return null;
  }
}

export type FolderItem = { id: string; title: string; vibeTags: string[] };
export type FolderRequest = { folderName: string; items: FolderItem[] };
export type FolderResult = { ok: true; suggestions: { id: string; rationale: string }[]; folderSeedTags: string[] }
  | { ok: false; fallback: true };

export function folderTags(tags?: readonly string[]) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.filter((tag) => typeof tag === "string" && !/\bbearer\s|@/i.test(tag))
    .map((tag) => tag.normalize("NFKC").trim().toLowerCase().replace(/[\s_]+/g, "-"))
    .filter((tag) => tag && tag.length <= 48))].slice(0, 5);
}

export function folderOverlap(tags: string[], seeds: string[]) {
  const left = folderTags(tags);
  const right = folderTags(seeds);
  const union = new Set([...left, ...right]);
  return union.size ? left.filter((tag) => right.includes(tag)).length / union.size : 0;
}

// Only per-request references leave the device. Keep saved IDs for confirmation.
export function folderCandidates(library: Record<string, LibraryItem>, exclude: (item: LibraryItem) => boolean) {
  const items: FolderItem[] = [];
  const keys = new Map<string, string>();
  for (const [key, item] of Object.entries(library)) {
    if (!item || item.isBookmarked === false || item.isNsfw ||
        typeof item.title !== "string" || !item.title.trim() || exclude(item)) continue;
    const id = "item-" + (items.length + 1);
    keys.set(id, key);
    items.push({ id, title: item.title.trim().slice(0, 200), vibeTags: folderTags(item.vibeTags) });
    if (items.length === 200) break;
  }
  return { items, keys };
}
