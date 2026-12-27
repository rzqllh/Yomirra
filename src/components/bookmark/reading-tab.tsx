"use client";

import * as React from "react";
import Link from "next/link";
import { Clock, Compass, MagnifyingGlass } from "@phosphor-icons/react";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { MangaSourceSelector } from "@/components/komik/manga-source-selector";
import { HistoryCard } from "@/components/komik/card/history-card";
import { getLibraryHref, getSearchHref, getCanonicalSavedDetailHref, getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { resolveCanonicalResume } from "@/shared/lib/canonical-resume";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { areSameSourceMangaIds } from "@/shared/lib/source-identity";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import { DuplicateReviewBanner } from "./duplicate-review-banner";
import { WorkIdentitySheets, type ManagedWorkTarget, type MergeSourceTarget } from "./work-identity-controls";
import type { useLibraryIdentityActions } from "@/shared/hooks/use-library-identity-actions";
import { getRelativeTime } from "@/shared/utils/date";

export { getRelativeTime };

export interface ReadingTabProps {
  groupedHistory: Array<{
    groupKey?: string;
    sourceId: string;
    mangaId: string;
    mangaTitle: string;
    coverUrl?: string;
    sourceName?: string;
    latestReadAt: number;
    chapters: Array<any>;
    sourceBindings?: CanonicalSourceIdentity[];
    preferredPrimary?: CanonicalSourceIdentity;
    preferenceKey?: string;
    preferenceAliases?: string[];
    canonicalWorkId?: string;
  }>;
  pendingDeletions: Set<string>;
  onRemoveHistory: (sourceId: string, mangaId: string, mangaTitle: string) => void;
  identityActions?: ReturnType<typeof useLibraryIdentityActions>;
}

export function ReadingTab({
  groupedHistory,
  pendingDeletions,
  onRemoveHistory,
  identityActions,
}: ReadingTabProps) {
  const [sourcePicker, setSourcePicker] = React.useState<{ sourceId: string; mangaId: string; title: string; review?: () => void } | null>(null);
  const [managingWork, setManagingWork] = React.useState<ManagedWorkTarget | null>(null);
  const [mergingWork, setMergingWork] = React.useState<MergeSourceTarget | null>(null);
  const [searchQuery, setSearchQuery] = React.useState("");
  const perTitlePrefs = useSettingsStore(state => state.perTitleSourcePreferences);
  const libraryItems = useLibraryStore(state => state.items);
  const disabledSources = useSourcePreferencesStore(state => state.disabledSources);
  const [deviceOffline, setDeviceOffline] = React.useState(false);
  React.useEffect(() => {
    const check = () => setDeviceOffline(navigator.onLine === false);
    check();
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, []);

  const visibleHistory = React.useMemo(
    () =>
      groupedHistory.filter(
        (g) =>
          !pendingDeletions.has(`${g.sourceId}::${g.mangaId}`) &&
          !g.chapters.some((c) =>
            pendingDeletions.has(`${c.sourceId || g.sourceId}::${c.mangaId || g.mangaId}`)
          ) &&
          !g.sourceBindings?.some((b) => pendingDeletions.has(`${b.sourceId}::${b.mangaId}`))
      ),
    [groupedHistory, pendingDeletions]
  );

  const filteredHistory = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return visibleHistory;
    return visibleHistory.filter((g) =>
      g.mangaTitle.toLowerCase().includes(q)
    );
  }, [visibleHistory, searchQuery]);

  if (visibleHistory.length === 0) {
    return (
      <EmptyState
        icon={<Clock size={36} weight="bold" />}
        title="Belum ada bacaan"
        description="Komik yang kamu mulai baca akan muncul di sini."
        action={
          <Button asChild variant="primary">
            <Link href={getLibraryHref()}>
              <Compass size={20} weight="regular" className="mr-1.5" />
              Cari bacaan
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <div
      role="tabpanel"
      id="tabpanel-reading"
      aria-labelledby="tab-reading"
      className="space-y-4"
    >
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
        <SearchInput
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onClear={() => setSearchQuery("")}
          placeholder="Cari bacaan aktif…"
          variant="raised"
          aria-label="Cari bacaan aktif di riwayat"
        />
      </div>

      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-bold text-text-muted tracking-wide">
          {searchQuery.trim()
            ? `${filteredHistory.length} dari ${visibleHistory.length} bacaan`
            : `${visibleHistory.length} bacaan aktif`}
        </span>
        <span className="text-xs text-text-muted">Terakhir dibaca</span>
      </div>

      {identityActions && identityActions.duplicateSuggestions.length > 0 && (
        <DuplicateReviewBanner
          suggestions={identityActions.duplicateSuggestions}
          onMerge={(s, primary) => void identityActions.handleMergeSuggestion(s, primary)}
          onMarkNotSame={(s) => void identityActions.handleRejectSuggestion(s)}
        />
      )}

      {filteredHistory.length === 0 ? (
        <EmptyState
          icon={<MagnifyingGlass size={36} weight="bold" />}
          title="Bacaan tidak ditemukan"
          description={`Tidak ada bacaan aktif yang cocok dengan kata kunci "${searchQuery}".`}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
              <Button
                variant="secondary"
                onClick={() => setSearchQuery("")}
                className="rounded-xl shadow-sm font-semibold"
              >
                Hapus pencarian
              </Button>
              <Button asChild variant="accent" className="rounded-xl shadow-sm font-bold">
                <Link href={getSearchHref(searchQuery)}>
                  <MagnifyingGlass size={18} weight="bold" className="mr-1.5" />
                  Cari di seluruh katalog
                </Link>
              </Button>
            </div>
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredHistory.map((group) => {
            const fallbackChapter = group.chapters[0] || {};
            // Use the verified saved-title identity when available. A source pair
            // is only a fallback for history-only works with no saved identity.
            const canonicalHref = getCanonicalSavedDetailHref(
              group.preferenceKey ?? `${fallbackChapter.sourceId || group.sourceId}::${fallbackChapter.mangaId || group.mangaId}`
            );
            // Older single-provider history records inherit the group identity.
            // A mixed group without chapter provenance must never guess a cursor.
            const explicitRefs = new Set(group.chapters.filter(ch => ch.sourceId && ch.mangaId)
              .map(ch => canonicalSourceKey(ch.sourceId, ch.mangaId)));
            const groupRef = canonicalSourceKey(group.sourceId, group.mangaId);
            const singleProvider = !group.preferenceKey &&
              (group.preferenceAliases?.length ?? 0) <= 1 &&
              [...explicitRefs].every(ref => ref === groupRef);
            const positions = group.chapters.flatMap(ch => {
              const sourceId = ch.sourceId && ch.mangaId ? ch.sourceId : singleProvider && !ch.sourceId && !ch.mangaId ? group.sourceId : undefined;
              const mangaId = ch.sourceId && ch.mangaId ? ch.mangaId : singleProvider && !ch.sourceId && !ch.mangaId ? group.mangaId : undefined;
              return sourceId && mangaId ? [{ sourceId: String(sourceId), mangaId: String(mangaId), chapterId: String(ch.chapterId ?? ""), readAt: Number(ch.readAt) || 0 }] : [];
            });
            const bindingMap = new Map<string, CanonicalSourceIdentity>();
            for (const b of group.sourceBindings ?? []) {
              bindingMap.set(canonicalSourceKey(b.sourceId, b.mangaId), b);
            }
            for (const pos of positions) {
              const key = canonicalSourceKey(pos.sourceId, pos.mangaId);
              if (!bindingMap.has(key)) bindingMap.set(key, { sourceId: pos.sourceId, mangaId: pos.mangaId });
            }
            const bindings = Array.from(bindingMap.values());
            const aliases = group.preferenceAliases ?? positions.map(ch => `${ch.sourceId}::${ch.mangaId}`);
            const observed = aliases.map(key => perTitlePrefs[key]).filter(Boolean);
            const preferredSourceId = group.preferredPrimary?.sourceId ?? (group.preferenceKey ? perTitlePrefs[group.preferenceKey]
              ?? observed[0] : observed[0]);
            const hasPreferenceConflict = !group.preferredPrimary && !(
              group.preferenceKey && perTitlePrefs[group.preferenceKey]
            ) && new Set(observed).size > 1;
            const staleSources = bindings.filter(ref => {
              const source = dynamicSourceRegistry.get(ref.sourceId) ?? getSourceMetadata(ref.sourceId);
              return !source || source.isEnabled === false || source.isInstalled === false ||
                Boolean(source.maintenance) || source.status === "in-dev" || source.status === "in-fix";
            }).map(ref => ref.sourceId);
            const decision = hasPreferenceConflict
              ? { action: "pick-source" as const, reason: "preference-conflict" as const }
              : resolveCanonicalResume({
              bindings,
              preferredSourceId,
              disabledSourceIds: disabledSources,
              unavailableSourceIds: staleSources,
              deviceOffline,
              lastRead: positions.filter(ch => ch.chapterId),
            });
            // Fail closed to canonical detail/picker if source cannot be chosen
            // safely (offline, unavailable, multiple candidates, conflicts).
            const resumeHref = decision.action === "resume"
              ? decision.chapterId
                ? getReaderHref(decision.source.sourceId, decision.source.mangaId, decision.chapterId, "/bookmark")
                : getMangaDetailHref(decision.source.sourceId, decision.source.mangaId, "/bookmark")
              : canonicalHref;

            // Keep displayed source label, chapter, %, and resumeHref bound to the exact same source binding.
            const contextIds = bindings.filter(b => b.sourceId === "komiku-ii").map(b => b.mangaId);
            const selectedChapter = decision.action === "resume"
              ? group.chapters.find((ch) => {
                  const chSrc = ch.sourceId || group.sourceId;
                  const chMid = ch.mangaId || group.mangaId;
                  if (chSrc !== decision.source.sourceId) return false;
                  const sameMid = chMid === decision.source.mangaId || areSameSourceMangaIds(chSrc, chMid, decision.source.mangaId, contextIds);
                  return sameMid && (!decision.chapterId || ch.chapterId === decision.chapterId);
                }) ?? group.chapters.find((ch) => {
                  const chSrc = ch.sourceId || group.sourceId;
                  const chMid = ch.mangaId || group.mangaId;
                  return chSrc === decision.source.sourceId &&
                    (chMid === decision.source.mangaId || areSameSourceMangaIds(chSrc, chMid, decision.source.mangaId, contextIds));
                })
              : fallbackChapter;

            const item = selectedChapter
              ? {
                  ...selectedChapter,
                  sourceId: decision.action === "resume" ? decision.source.sourceId : (selectedChapter.sourceId || group.sourceId),
                  mangaId: decision.action === "resume" ? decision.source.mangaId : (selectedChapter.mangaId || group.mangaId),
                  mangaTitle: selectedChapter.mangaTitle || group.mangaTitle,
                  coverUrl: selectedChapter.coverUrl || group.coverUrl,
                }
              : {
                  sourceId: decision.action === "resume" ? decision.source.sourceId : group.sourceId,
                  mangaId: decision.action === "resume" ? decision.source.mangaId : group.mangaId,
                  chapterId: "",
                  mangaTitle: group.mangaTitle,
                  coverUrl: group.coverUrl,
                  readAt: group.latestReadAt,
                };

            const sourceBindingsForCard = bindings.map((ref) => ({
              sourceId: ref.sourceId,
              mangaId: ref.mangaId,
              title: group.mangaTitle,
            }));

            const bindingKeys = new Set(bindings.map((ref) => canonicalSourceKey(ref.sourceId, ref.mangaId)));
            const canonicalWorkId =
              group.canonicalWorkId ??
              group.chapters.find((c) => typeof c.canonicalWorkId === "string" && c.canonicalWorkId)?.canonicalWorkId ??
              Object.values(libraryItems ?? {}).find(
                (entry) =>
                  entry.canonicalWorkId &&
                  (bindingKeys.has(canonicalSourceKey(entry.sourceId, entry.mangaId)) ||
                    entry.linkedSources?.some((link) => bindingKeys.has(canonicalSourceKey(link.sourceId, link.mangaId))))
              )?.canonicalWorkId;
            const hasRemainingDuplicate = identityActions
              ? identityActions.duplicateSuggestions.some((suggestion) =>
                  suggestion.left.sourceBindings.some((ref) => bindingKeys.has(canonicalSourceKey(ref.sourceId, ref.mangaId))) ||
                  suggestion.right.sourceBindings.some((ref) => bindingKeys.has(canonicalSourceKey(ref.sourceId, ref.mangaId)))
                )
              : false;
            const canOpenMergePicker = identityActions
              ? identityActions.buildMergeTargetsFor(bindings, canonicalWorkId).some(target => !target.blockedReason) &&
                (bindings.length <= 1 || hasRemainingDuplicate)
              : false;

            const workIdentityActions = identityActions
              ? {
                  sourceBindingsCount: bindings.length,
                  onOpenSourcePicker: () => setSourcePicker({ sourceId: item.sourceId, mangaId: item.mangaId, title: group.mangaTitle, review: canOpenMergePicker ? () => setMergingWork({ title: group.mangaTitle, sourceBindings: bindings, preferredPrimary: { sourceId: item.sourceId, mangaId: item.mangaId }, canonicalWorkId }) : undefined }),
                  canUndoMerge: identityActions.canUndoMerge,
                  onOpenManageSources: bindings.length > 1 ? () =>
                    setManagingWork({
                      title: group.mangaTitle,
                      sourceBindings: bindings,
                      canonicalWorkId,
                      sources: bindings.map((ref) => {
                        const refIds = bindings.filter(b => b.sourceId === "komiku-ii").map(b => b.mangaId);
                        const refCh = group.chapters.find(
                          (c) =>
                            (c.sourceId || group.sourceId) === ref.sourceId &&
                            ((c.mangaId || group.mangaId) === ref.mangaId ||
                              areSameSourceMangaIds(ref.sourceId, c.mangaId || group.mangaId, ref.mangaId, refIds))
                        );
                        return {
                          sourceId: ref.sourceId,
                          mangaId: ref.mangaId,
                          sourceName: getSourceDisplayName(ref.sourceId) || ref.sourceId,
                          chapterLabel: refCh?.chapterTitle,
                          progressPercent: refCh?.seriesProgressPercent ?? refCh?.progressPercent,
                          href: getMangaDetailHref(ref.sourceId, ref.mangaId, "/bookmark"),
                          isPrimary:
                            (group.preferredPrimary?.sourceId ?? item.sourceId) === ref.sourceId &&
                            (group.preferredPrimary?.mangaId ?? item.mangaId) === ref.mangaId,
                        };
                      }),
                    }) : undefined,
                  onMakeCurrentPrimary:
                    bindings.length > 1
                      ? () =>
                          void identityActions.handleSetPrimary(bindings, {
                            sourceId: item.sourceId,
                            mangaId: item.mangaId,
                          })
                      : undefined,
                  onOpenMergePicker: canOpenMergePicker ? () =>
                    setMergingWork({
                      title: group.mangaTitle,
                      sourceBindings: bindings,
                      preferredPrimary: { sourceId: item.sourceId, mangaId: item.mangaId },
                      canonicalWorkId,
                    }) : undefined,
                  onSplitCurrentSource:
                    bindings.length > 1
                      ? () =>
                          void identityActions.handleSplitSource(bindings, {
                            sourceId: item.sourceId,
                            mangaId: item.mangaId,
                          })
                      : undefined,
                  onUndoMerge: identityActions.canUndoMerge ? () => void identityActions.handleUndo() : undefined,
                }
              : undefined;

            return (
              <HistoryCard
                key={group.groupKey ?? `${group.sourceId}::${group.mangaId}`}
                item={item}
                sourceBindings={sourceBindingsForCard}
                canonicalDetailHref={canonicalHref}
                resumeHref={resumeHref}
                clarifyProgress
                onDeleteOverride={(sourceId, mangaId, title) => onRemoveHistory(sourceId, mangaId, title)}
                workIdentityActions={workIdentityActions}
              />
            );
          })}
        </div>
      )}

      {sourcePicker && <MangaSourceSelector {...sourcePicker} open onOpenChange={open => { if (!open) setSourcePicker(null); }} returnTo="/bookmark" onReviewCandidates={sourcePicker.review} />}
      {identityActions && (
        <WorkIdentitySheets
          managingWork={managingWork}
          onCloseManage={() => setManagingWork(null)}
          mergingWork={mergingWork}
          onCloseMerge={() => setMergingWork(null)}
          actions={identityActions}
        />
      )}
    </div>
  );
}
