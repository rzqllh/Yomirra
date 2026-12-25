"use client";

import * as React from "react";
import { toast } from "@/shared/lib/notify";
import {
  canonicalSourceKey,
  groupVerifiedCatalogEntries,
  type CanonicalEvidenceEntry,
  type CanonicalSourceIdentity,
} from "@/shared/lib/canonical-identity";
import {
  findDuplicateReviewSuggestions,
  type DeduplicationWorkProfile,
  type DuplicateReviewSuggestion,
} from "@/shared/lib/library-deduplication";
import { isBlockedByNegativeDecision } from "@/shared/lib/library-identity-overlay";
import { buildHistoryCatalogEntries, isWorkContentVisible, collectExplicitNsfwRefs } from "@/shared/lib/work-resolution";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { getSourceDisplayName, getSourceMetadata } from "@/shared/sources/source-registry";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { useMounted } from "@/shared/hooks/use-mounted";

type WorkEntry = CanonicalEvidenceEntry & {
  title?: string;
  author?: string;
  genres?: readonly string[];
  format?: string;
  status?: string;
  coverUrl?: string;
  isNsfw?: boolean;
};

export interface WorkMergeTargetItem {
  groupKey: string;
  title: string;
  sourceLabel: string;
  sourceBindings: readonly CanonicalSourceIdentity[];
  canonicalWorkId?: string;
  blockedReason?: string;
}

export function useLibraryIdentityActions() {
  const isMounted = useMounted();
  const rawLibraryItems = useLibraryStore((state) => state.items);
  const rawHistoryItems = useHistoryStore((state) => state.items);
  const libraryItemsMap = React.useMemo(() => rawLibraryItems ?? {}, [rawLibraryItems]);
  const historyItemsMap = React.useMemo(() => rawHistoryItems ?? {}, [rawHistoryItems]);
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const { status: nsfwStatus, ids: nsfwSourceIds } = useNsfwSourceIds();

  const overlay = useLibraryIdentityStore((state) => state.overlay);
  const lastUndo = useLibraryIdentityStore((state) => state.lastUndo);
  const mergeWorks = useLibraryIdentityStore((state) => state.mergeWorks);
  const setPrimarySource = useLibraryIdentityStore((state) => state.setPrimarySource);
  const splitSource = useLibraryIdentityStore((state) => state.splitSource);
  const markNotSame = useLibraryIdentityStore((state) => state.markNotSame);
  const dismissSuggestion = useLibraryIdentityStore((state) => state.dismissSuggestion);
  const undoLastAction = useLibraryIdentityStore((state) => state.undoLastAction);

  const unifiedGroups = React.useMemo(() => {
    if (!isMounted) return [];
    const savedList = Object.values(libraryItemsMap).filter((item) => item.isBookmarked !== false);
    const historyList = Object.values(historyItemsMap);
    const explicitNsfwRefs = collectExplicitNsfwRefs([...savedList, ...historyList], showNonExplicit);

    const visibleSaved: WorkEntry[] = savedList.filter((item) => {
      if (!hideNsfw) return true;
      if (nsfwStatus !== "KNOWN") return false;
      const source = dynamicSourceRegistry.get(item.sourceId) ?? getSourceMetadata(item.sourceId);
      if (item.isNsfw || nsfwSourceIds.has(item.sourceId) || source?.isNsfw) return false;
      return isWorkContentVisible({
        sourceId: item.sourceId,
        mangaId: item.mangaId,
        item,
        hideNsfw,
        showNonExplicit,
        nsfwStatus,
        nsfwSourceIds,
        explicitNsfwRefs,
      });
    });

    const visibleHistoryEntries: WorkEntry[] = buildHistoryCatalogEntries(historyItemsMap)
      .filter((entry) => {
        if (!hideNsfw) return true;
        if (nsfwStatus !== "KNOWN") return false;
        return isWorkContentVisible({
          sourceId: entry.sourceId,
          mangaId: entry.mangaId,
          item: entry as unknown as LibraryItem,
          hideNsfw,
          showNonExplicit,
          nsfwStatus,
          nsfwSourceIds,
          explicitNsfwRefs,
        });
      })
      .map((entry) => {
        const hist = historyList.find(
          (h) => h.sourceId === entry.sourceId && h.mangaId === entry.mangaId
        );
        return {
          ...entry,
          genres: hist?.genres,
          status: hist?.status,
          savedTitleAliases: hist?.savedTitleId ? [hist.savedTitleId] : undefined,
        };
      });

    return groupVerifiedCatalogEntries<WorkEntry>(visibleSaved, {
      historyEntries: visibleHistoryEntries,
      overlay,
    });
  }, [
    isMounted,
    libraryItemsMap,
    historyItemsMap,
    hideNsfw,
    showNonExplicit,
    nsfwStatus,
    nsfwSourceIds,
    overlay,
  ]);

  const workProfiles = React.useMemo<DeduplicationWorkProfile[]>(() => {
    return unifiedGroups.map((group) => {
      const rep = group.representative;
      const titles = Array.from(
        new Set(group.members.map((m) => m.title?.trim()).filter((t): t is string => Boolean(t)))
      );
      const genres = Array.from(
        new Set(group.members.flatMap((m) => m.genres ?? []).filter(Boolean))
      );
      return {
        groupKey: group.displayKey,
        title: rep.title || titles[0] || rep.mangaId,
        altTitles: titles.slice(1),
        author: rep.author || group.members.find((m) => m.author)?.author,
        genres,
        format: rep.format || group.members.find((m) => m.format)?.format,
        status: rep.status || group.members.find((m) => m.status)?.status,
        isNsfw: group.members.some((m) => m.isNsfw === true),
        canonicalWorkId: group.members.find((m) => m.canonicalWorkId)?.canonicalWorkId,
        sourceBindings: group.sourceBindings,
      };
    });
  }, [unifiedGroups]);

  const duplicateSuggestions = React.useMemo(
    () => findDuplicateReviewSuggestions(workProfiles, overlay),
    [workProfiles, overlay]
  );

  const handleUndo = React.useCallback(async () => {
    const ok = await undoLastAction();
    if (ok) {
      toast.info("Perubahan dibatalkan", { description: "Susunan judul dikembalikan." });
    }
    return ok;
  }, [undoLastAction]);

  const handleMergeWorks = React.useCallback(
    async (
      refsA: readonly CanonicalSourceIdentity[],
      refsB: readonly CanonicalSourceIdentity[],
      preferredPrimary?: CanonicalSourceIdentity,
      label?: string
    ) => {
      const ok = await mergeWorks(refsA, refsB, preferredPrimary, label);
      if (ok) {
        toast.info("Judul digabungkan", { description: "Sumber tampil dalam satu kartu.",
          action: {
            label: "Urungkan",
            onClick: () => {
              void handleUndo();
            },
          },
          duration: 5000,
        });
      }
      return ok;
    },
    [mergeWorks, handleUndo]
  );

  const handleMergeSuggestion = React.useCallback(
    async (
      suggestion: DuplicateReviewSuggestion,
      preferredPrimary?: CanonicalSourceIdentity
    ) => {
      const targetPrimary = preferredPrimary ?? suggestion.left.sourceBindings[0];
      const allCandidateRefs = [
        ...suggestion.left.sourceBindings,
        ...suggestion.right.sourceBindings,
      ];
      const isRightPrimary = suggestion.right.sourceBindings.some(
        (b) =>
          targetPrimary &&
          b.sourceId === targetPrimary.sourceId &&
          b.mangaId === targetPrimary.mangaId
      );
      const primaryTitle = isRightPrimary
        ? suggestion.right.title
        : suggestion.left.title;
      return handleMergeWorks(
        suggestion.left.sourceBindings,
        suggestion.right.sourceBindings,
        targetPrimary ?? allCandidateRefs[0],
        `Gabungkan ${primaryTitle}`
      );
    },
    [handleMergeWorks]
  );

  const handleRejectSuggestion = React.useCallback(
    async (suggestion: DuplicateReviewSuggestion) => {
      const ok = await markNotSame(suggestion.left.sourceBindings, suggestion.right.sourceBindings);
      if (ok) {
        toast.info("Judul tetap terpisah", { description: "Kedua judul ditandai sebagai seri berbeda.",
          action: {
            label: "Urungkan",
            onClick: () => {
              void handleUndo();
            },
          },
          duration: 5000,
        });
      }
      return ok;
    },
    [markNotSame, handleUndo]
  );

  const handleDismissSuggestion = React.useCallback(
    async (suggestion: DuplicateReviewSuggestion) => {
      return dismissSuggestion(suggestion.left.sourceBindings, suggestion.right.sourceBindings);
    },
    [dismissSuggestion]
  );

  const handleSetPrimary = React.useCallback(
    async (groupMembers: readonly CanonicalSourceIdentity[], primaryRef: CanonicalSourceIdentity) => {
      const ok = await setPrimarySource(groupMembers, primaryRef);
      if (ok) {
        const label = getSourceDisplayName(primaryRef.sourceId) || primaryRef.sourceId;
        toast.success("Sumber utama diperbarui", { description: label });
      }
      return ok;
    },
    [setPrimarySource]
  );

  const handleSplitSource = React.useCallback(
    async (groupMembers: readonly CanonicalSourceIdentity[], memberToSplit: CanonicalSourceIdentity) => {
      const ok = await splitSource(groupMembers, memberToSplit);
      if (ok) {
        toast.info("Sumber dipisahkan", { description: "Sumber tampil sebagai kartu tersendiri.",
          action: {
            label: "Urungkan",
            onClick: () => {
              void handleUndo();
            },
          },
          duration: 5000,
        });
      }
      return ok;
    },
    [splitSource, handleUndo]
  );

  const buildMergeTargetsFor = React.useCallback(
    (sourceBindings: readonly CanonicalSourceIdentity[], canonicalWorkId?: string): WorkMergeTargetItem[] => {
      const currentKeys = new Set(sourceBindings.map((r) => canonicalSourceKey(r.sourceId, r.mangaId)));
      return workProfiles
        .filter((profile) =>
          !profile.sourceBindings.some((r) => currentKeys.has(canonicalSourceKey(r.sourceId, r.mangaId)))
        )
        .map((profile) => {
          const sources = Array.from(
            new Set(profile.sourceBindings.map((b) => getSourceDisplayName(b.sourceId) || b.sourceId))
          ).join(", ");
          let blockedReason: string | undefined;
          if (canonicalWorkId && profile.canonicalWorkId && canonicalWorkId !== profile.canonicalWorkId) {
            blockedReason = "Konflik identitas kanonik";
          } else if (isBlockedByNegativeDecision(sourceBindings, profile.sourceBindings, overlay)) {
            blockedReason = "Ditandai bukan seri yang sama";
          }
          return {
            groupKey: profile.groupKey,
            title: profile.title,
            sourceLabel: sources,
            sourceBindings: profile.sourceBindings,
            canonicalWorkId: profile.canonicalWorkId,
            blockedReason,
          };
        });
    },
    [workProfiles, overlay]
  );

  return {
    overlay,
    duplicateSuggestions,
    canUndoMerge: Boolean(lastUndo),
    handleMergeSuggestion,
    handleRejectSuggestion,
    handleDismissSuggestion,
    handleMergeWorks,
    handleSetPrimary,
    handleSplitSource,
    handleUndo,
    buildMergeTargetsFor,
  };
}
