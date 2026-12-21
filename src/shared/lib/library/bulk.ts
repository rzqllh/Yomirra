import { useCollectionStore } from "@/shared/store/collection-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useUpdateStore } from "@/shared/store/update-store";
import type { PendingCollectionOp, ReadingStatus } from "@/shared/types/collection";
import type { MangaUpdateItem } from "@/shared/types/update";
import { captureFolderOwner } from "../folder-suggestions";
import { provenReferences } from "../canonical-identity";
import { libraryItemKey, libraryMembershipKeys } from "../library-identity";
import { clearOfflineTitles } from "./offline";
import type { SavedGroup } from "./sorting";

export type BulkAction =
  | { kind: "move"; folder: string }
  | { kind: "status"; status: ReadingStatus }
  | { kind: "read" | "unread" | "offline" };

const stale = () => new Error("Pilihan berubah. Periksa lagi.");

export async function applyBulk(groups: SavedGroup[], action: BulkAction) {
  const sameOwner = captureFolderOwner();
  const members = [...new Set(groups.flatMap((group) => group.members))];
  const keys = new Set(members.flatMap(libraryMembershipKeys));
  const valid = () => Boolean(sameOwner?.()) && members.every((member) =>
    useLibraryStore.getState().items[libraryItemKey(member)] === member && member.isBookmarked !== false);
  if (!members.length || !valid()) throw stale();
  if (action.kind === "offline") {
    const refs = members.flatMap(provenReferences).map((entry) => JSON.stringify([entry.sourceId, entry.mangaId]));
    return clearOfflineTitles(new Set(refs), valid);
  }

  if (action.kind === "read" || action.kind === "unread") {
    const original = useUpdateStore.getState().items;
    const items = { ...original };
    const seenAt = action.kind === "read" ? new Date().toISOString() : undefined;
    const changed = new Set<string>();
    for (const member of members) {
      const existing = libraryMembershipKeys(member).filter((key) => original[key]);
      for (const key of existing.length ? existing : [libraryItemKey(member)]) {
        const update: MangaUpdateItem = original[key] ?? {
          sourceId: member.sourceId, mangaId: member.mangaId, mangaTitle: member.title, savedTitleId: member.id,
        };
        items[key] = { ...update, seenAt, manualUnread: !seenAt };
        if (seenAt && update.latestChapterNumber !== undefined) {
          items[key].readThrough = [update.latestChapterVolume ?? null, update.latestChapterNumber];
          items[key].unreadChapters = [];
        }
        changed.add(key);
      }
    }
    useUpdateStore.setState({ items });
    return () => {
      const current = useUpdateStore.getState().items;
      if (!valid() || [...changed].some((key) => current[key] !== items[key])) throw stale();
      const restored = { ...current };
      for (const key of changed) {
        if (original[key]) restored[key] = original[key];
        else delete restored[key];
      }
      useUpdateStore.setState({ items: restored });
    };
  }

  const state = useCollectionStore.getState();
  const before = state.membershipsByManga;
  const statuses = state.readingStatusByManga;
  const ops: PendingCollectionOp[] = [];
  const inverse: PendingCollectionOp[] = [];
  if (action.kind === "move") {
    if (!state.collections.some((folder) => folder.id === action.folder)) throw stale();
    for (const key of keys) {
      for (const id of before[key] ?? []) {
        ops.push({ type: "removeMembership", mangaKeys: [key], collectionId: id });
        inverse.push({ type: "addMembership", mangaKey: key, collectionId: id });
      }
    }
    for (const member of members) {
      ops.push({ type: "addMembership", mangaKey: libraryItemKey(member), collectionId: action.folder });
    }
    inverse.unshift({ type: "removeMembership", mangaKeys: [...keys], collectionId: action.folder });
  } else if (action.kind === "status") {
    ops.push({ type: "clearReadingStatus", mangaKeys: [...keys] });
    inverse.push({ type: "clearReadingStatus", mangaKeys: [...keys] });
    for (const member of members) {
      ops.push({ type: "setReadingStatus", mangaKey: libraryItemKey(member), status: action.status });
    }
    for (const key of keys) {
      if (statuses[key]) inverse.push({ type: "setReadingStatus", mangaKey: key, status: statuses[key] });
    }
  }
  state.applyOperations(ops);
  const applied = useCollectionStore.getState();
  return () => {
    const current = useCollectionStore.getState();
    if (!valid()) throw stale();
    for (const key of keys) {
      if (action.kind === "move") {
        if (JSON.stringify(current.membershipsByManga[key]) !== JSON.stringify(applied.membershipsByManga[key]) ||
          before[key]?.some((id) => !current.collections.some((folder) => folder.id === id))) throw stale();
      } else if (current.readingStatusByManga[key] !== applied.readingStatusByManga[key]) throw stale();
    }
    current.applyOperations(inverse);
  };
}
