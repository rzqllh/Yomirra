"use client";

import * as React from "react";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { getReadingOwnerRevision, isLocalReadingOwnerInvalidated } from "@/shared/lib/local-data-owner";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { canonicalSourceKey, groupVerifiedCatalogEntries, indexVerifiedGroups, canonicalGroupPreferenceAliases, type CanonicalEvidenceEntry, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { isWorkContentVisible, collectExplicitNsfwRefs, indexKomikuIIHistoryAliases } from "@/shared/lib/work-resolution";
import { useMounted } from "@/shared/hooks/use-mounted";
import { useCollectionStore } from "@/shared/store/collection-store";
import { isOnHold } from "@/shared/lib/library/reading-queue";
import type { MangaKey } from "@/shared/types/collection";
import { toast } from "@/shared/lib/notify";

export function useBookmarkReading() {
  const isMounted = useMounted();
  const historyItemsState = useHistoryStore((state) => state.items);
  const savedLibraryItems = useLibraryStore((state) => state.items);
  const identityOverlay = useLibraryIdentityStore((state) => state.overlay);
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const explicitNsfwRefs = React.useMemo(() => collectExplicitNsfwRefs([
    ...Object.values(savedLibraryItems), ...Object.values(historyItemsState),
  ], showNonExplicit), [savedLibraryItems, historyItemsState, showNonExplicit]);
  const removeMangaHistory = useHistoryStore((state) => state.removeMangaHistory);
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const { status: nsfwStatus, ids: nsfwSourceIds } = useNsfwSourceIds();
  const { isSourceDisabled } = useSourcePreferencesStore();
  const readingStatusByManga = useCollectionStore((state) => state.readingStatusByManga);

  // Groups and their chapters are sorted below, after visibility checks.
  const rawHistoryItems = React.useMemo(() => isMounted ? Object.values(historyItemsState) : [],
    [historyItemsState, isMounted]);
  const komikuIIAliases = React.useMemo(() => indexKomikuIIHistoryAliases(rawHistoryItems), [rawHistoryItems]);

  let historyItems = rawHistoryItems.filter((item) => {
    const mangaKey = `${item.sourceId}::${item.mangaId}` as MangaKey;
    if (readingStatusByManga[mangaKey] === "completed") return false;
    if (isSourceDisabled(item.sourceId)) return false;
    const source = dynamicSourceRegistry.get(item.sourceId);
    if (source && source.status === "unavailable") return false;
    return true;
  });

  if (hideNsfw) {
    if (nsfwStatus !== "KNOWN") {
      historyItems = [];
    } else {
      historyItems = historyItems.filter(
        (item) => isWorkContentVisible({
          sourceId: item.sourceId, mangaId: item.mangaId, item,
          hideNsfw, showNonExplicit, nsfwStatus, nsfwSourceIds, explicitNsfwRefs,
        })
      );
    }
  }

  const verifiedGroups = React.useMemo(() => {
    // Original source-specific cursor rows remain unmodified.
    const savedEntries: CanonicalEvidenceEntry[] = Object.values(savedLibraryItems)
      .filter(item => item.isBookmarked !== false);
    const historyOnlyEntries: CanonicalEvidenceEntry[] = historyItems.map(item => ({
      sourceId: item.sourceId,
      mangaId: item.mangaId,
      ...(item.savedTitleId ? { savedTitleAliases: [item.savedTitleId] } : {}),
    }));
    return groupVerifiedCatalogEntries(savedEntries, {
      historyEntries: historyOnlyEntries,
      overlay: identityOverlay,
    });
  }, [savedLibraryItems, historyItems, identityOverlay]);
  const verifiedGroupByKey = React.useMemo(
    () => new Map(verifiedGroups.map((group) => [group.displayKey, group])),
    [verifiedGroups]
  );
  const verifiedIndex = React.useMemo(() => indexVerifiedGroups(verifiedGroups), [verifiedGroups]);
  const preferenceAliasesByGroup = React.useMemo(() =>
    new Map(verifiedGroups.map(group => [
      group.displayKey, canonicalGroupPreferenceAliases(group),
    ])),
  [verifiedGroups]);

  const groupedHistory = React.useMemo(() => {
    const getTimestamp = (val: unknown): number => {
      if (typeof val === "number" && !isNaN(val)) return val;
      if (typeof val === "string") {
        const parsed = new Date(val).getTime();
        return isNaN(parsed) ? 0 : parsed;
      }
      if (val && typeof val === "object" && "seconds" in val) {
        return (val as { seconds: number }).seconds * 1000;
      }
      return 0;
    };

    const groups: Record<
      string,
      {
        groupKey: string;
        sourceId: string;
        mangaId: string;
        mangaTitle: string;
        coverUrl?: string;
        sourceName?: string;
        latestReadAt: number;
        chapters: typeof historyItems;
        sourceBindings?: CanonicalSourceIdentity[];
        preferredPrimary?: CanonicalSourceIdentity;
        preferenceKey?: string;
        preferenceAliases?: string[];
      }
    > = {};

    historyItems.forEach((item) => {
      const anchorId = item.sourceId === "komiku-ii" ? komikuIIAliases.get(item.mangaId) ?? item.mangaId : item.mangaId;
      const anchorKey = canonicalSourceKey(item.sourceId, anchorId);
      const canonicalKey = verifiedIndex.get(canonicalSourceKey(item.sourceId, item.mangaId)) ?? verifiedIndex.get(anchorKey);
      const key = canonicalKey ?? anchorKey;
      const itemTimestamp = getTimestamp(item.readAt);
      const normalizedItem = { ...item, readAt: itemTimestamp };
      const verifiedGroup = canonicalKey ? verifiedGroupByKey.get(canonicalKey) : undefined;

      if (!groups[key]) {
        groups[key] = {
          groupKey: key,
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          mangaTitle: item.mangaTitle,
          coverUrl: item.coverUrl,
          sourceName: item.sourceName,
          latestReadAt: itemTimestamp,
          chapters: [],
          ...(verifiedGroup ? {
            sourceBindings: [...verifiedGroup.sourceBindings],
            preferredPrimary: verifiedGroup.preferredPrimary,
          } : {}),
          preferenceKey: canonicalKey
            ? preferenceAliasesByGroup.get(canonicalKey)?.[0]
            : `${item.sourceId}::${anchorId}`,
          preferenceAliases: canonicalKey
            ? preferenceAliasesByGroup.get(canonicalKey)
            : [`${item.sourceId}::${anchorId}`],
        };
      }
      groups[key].chapters.push(normalizedItem);
      if (itemTimestamp > groups[key].latestReadAt) {
        groups[key].latestReadAt = itemTimestamp;
      }
    });

    // Ensure each group's chapters are sorted descending so chapters[0] is always the latest chapter read
    Object.values(groups).forEach((group) => {
      group.chapters.sort((a, b) => getTimestamp(b.readAt) - getTimestamp(a.readAt));
      if (group.chapters.length > 0) {
        const latest = group.chapters[0];
        group.latestReadAt = getTimestamp(latest.readAt);
        group.sourceId = latest.sourceId;
        group.mangaId = latest.mangaId;
        group.sourceName = latest.sourceName ?? group.sourceName;
        group.mangaTitle = latest.mangaTitle || group.mangaTitle;
        group.coverUrl = latest.coverUrl || group.coverUrl;
      }
    });

    return Object.values(groups)
      .filter((group) => !isOnHold(group.preferenceAliases ?? [], readingStatusByManga))
      .sort((a, b) => b.latestReadAt - a.latestReadAt);
  }, [historyItems, komikuIIAliases, verifiedIndex, verifiedGroupByKey, preferenceAliasesByGroup, readingStatusByManga]);

  // Undo / delete state
  const [pendingDeletions, setPendingDeletions] = React.useState<Set<string>>(new Set());
  const deleteTimeouts = React.useRef<Record<string, NodeJS.Timeout>>({});
  const [itemToDelete, setItemToDelete] = React.useState<{
    sourceId: string;
    mangaId: string;
    mangaTitle: string;
  } | null>(null);

  const handleRemoveHistory = (sourceId: string, mangaId: string) => {
    const itemKey = `${sourceId}::${mangaId}`;
    // A grouped History card represents all verified source sessions of a work.
    // Match across primary, chapter entries, or bindings because preferredPrimary can differ from group.sourceId.
    const group = groupedHistory.find(
      (g) =>
        (g.sourceId === sourceId && g.mangaId === mangaId) ||
        g.chapters.some((c) => c.sourceId === sourceId && c.mangaId === mangaId) ||
        g.sourceBindings?.some((b) => b.sourceId === sourceId && b.mangaId === mangaId)
    );
    const sourceRefs = group
      ? [
          ...new Map(
            [
              ...group.chapters.map((chapter) => ({
                sourceId: chapter.sourceId || group.sourceId,
                mangaId: chapter.mangaId || group.mangaId,
              })),
              ...(group.sourceBindings ?? []),
              { sourceId: group.sourceId, mangaId: group.mangaId },
            ].map((ref) => [canonicalSourceKey(ref.sourceId, ref.mangaId), ref])
          ).values(),
        ]
      : [{ sourceId, mangaId }];
    const pendingKeys = Array.from(
      new Set([
        itemKey,
        ...(group ? [`${group.sourceId}::${group.mangaId}`] : []),
        ...sourceRefs.map((ref) => `${ref.sourceId}::${ref.mangaId}`),
      ])
    );
    const timeoutKey = group?.groupKey ?? itemKey;

    setPendingDeletions((prev) => {
      const next = new Set(prev);
      for (const key of pendingKeys) next.add(key);
      return next;
    });

    const expiresAt = Date.now() + 4500;
    toast.info("Riwayat akan dihapus", {
      description: "Progres ikut dihapus.",
      className: "history-undo-toast",
      action: {
        label: "Urungkan",
        onClick: () => {
          if (deleteTimeouts.current[timeoutKey]) {
            clearTimeout(deleteTimeouts.current[timeoutKey]);
            delete deleteTimeouts.current[timeoutKey];
          }
          setPendingDeletions((prev) => {
            const next = new Set(prev);
            for (const key of pendingKeys) next.delete(key);
            return next;
          });
          toast.info("Penghapusan dibatalkan", { description: "Riwayat baca dipertahankan." });
        },
      },
      expiresAt,
    });

    const revision = getReadingOwnerRevision();
    deleteTimeouts.current[timeoutKey] = setTimeout(() => {
      if (revision !== getReadingOwnerRevision() || isLocalReadingOwnerInvalidated()) return;
      for (const ref of sourceRefs) removeMangaHistory(ref.sourceId, ref.mangaId);
      setPendingDeletions((prev) => {
        const next = new Set(prev);
        for (const key of pendingKeys) next.delete(key);
        return next;
      });
      delete deleteTimeouts.current[timeoutKey];
    }, Math.max(0, expiresAt - Date.now()));
  };

  const confirmDeleteHistory = () => {
    if (!itemToDelete) return;
    removeMangaHistory(itemToDelete.sourceId, itemToDelete.mangaId);
    toast.info("Riwayat dihapus", { className: "yomirra-toast-destructive", description: "Progres baca komik ini tidak lagi tersimpan." });
    setItemToDelete(null);
  };

  return {
    isMounted,
    groupedHistory,
    pendingDeletions,
    itemToDelete,
    setItemToDelete,
    handleRemoveHistory,
    confirmDeleteHistory,
  };
}
