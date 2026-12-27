"use client";

import * as React from "react";
import { apiClient } from "@/shared/api-client";
import { getAllSourceMetadata } from "@/shared/sources/source-registry";
import { resolveQuickSearchScope } from "@/shared/sources/discovery-source-policy";
import { normalizeWorkTitle } from "@/shared/lib/library-deduplication";
import { isContentVisible, sourceReadScope } from "@/shared/sources/content-policy";
import { getReadingOwnerRevision, isLocalReadingOwnerInvalidated } from "@/shared/lib/local-data-owner";
import { Compass, Star, ArrowRight } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useHistoryStore } from "@/shared/store/history-store";
import { useVerifiedSourceGroup } from "@/shared/hooks/use-verified-source-group";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import type { CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { areSameSourceMangaIds } from "@/shared/lib/source-identity";
import { useLibraryStore } from "@/shared/store/library-store";
import { canonicalGroupPreferenceKey, canonicalGroupPreferenceAliases } from "@/shared/lib/canonical-identity";
import { useSettingsStore } from "@/shared/store/settings-store";
import { resolveSourceMetadata as getSourceMetadata, isCanonicalBindingAvailable, collectExplicitNsfwRefs, isWorkContentVisible } from "@/shared/lib/work-resolution";
import { toast } from "@/shared/lib/notify";
import Link from "next/link";
import { cn } from "@/shared/utils/cn";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

interface MangaSourceSelectorProps {
  sourceId: string;
  mangaId: string;
  title: string;
  isTemporaryFallback?: boolean;
  verifiedSources?: readonly CanonicalSourceIdentity[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  returnTo?: string;
  onReviewCandidates?: () => void;
}

function getMatchLabel(confidence?: string): string {
  if (confidence === "CONFIRMED") return "Terverifikasi";
  if (confidence === "HIGH_CONFIDENCE") return "Cocok";
  return "Terhubung";
}

export function MangaSourceSelector({
  sourceId,
  mangaId,
  title,
  isTemporaryFallback = false,
  verifiedSources, open, onOpenChange, returnTo, onReviewCandidates,
}: MangaSourceSelectorProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const isOpen = open ?? internalOpen;
  const setIsOpen = onOpenChange ?? setInternalOpen;
  const history = useHistoryStore(state => state.items);

  const savedItems = useLibraryStore((state) => state.items);
  const libraryItem = useLibraryStore((state) =>
    state.getLibraryItem(sourceId, mangaId) || state.resolveBySourceRef(sourceId, mangaId)
  );
  const [discoveryResult, setDiscovery] = React.useState<{ verified: CanonicalSourceIdentity[]; candidates: Array<CanonicalSourceIdentity & { title: string }>; partial: boolean; ownerRevision: number } | null>(null);
  const discovery = discoveryResult?.ownerRevision === getReadingOwnerRevision() && !isLocalReadingOwnerInvalidated() ? discoveryResult : null;
  const [discovering, setDiscovering] = React.useState(false);
  const [discoveryError, setDiscoveryError] = React.useState(false);
  const request = React.useRef<AbortController | null>(null);
  const scope = useSettingsStore(sourceReadScope);
  const verifiedGroup = useVerifiedSourceGroup(sourceId, mangaId, [...(verifiedSources ?? []), ...(discovery?.verified ?? [])]);
  const titleKey = verifiedGroup
    ? canonicalGroupPreferenceKey(verifiedGroup)
    : libraryItem?.id || `${sourceId}::${mangaId}`;
  const preferenceAliases = verifiedGroup
    ? canonicalGroupPreferenceAliases(verifiedGroup)
    : [titleKey];
  const prefs = useSettingsStore((state) => state.perTitleSourcePreferences);
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  const explicitNsfwRefs = collectExplicitNsfwRefs([...Object.values(savedItems), ...Object.values(history)], showNonExplicit);
  const perTitlePref = prefs[titleKey] ??
    preferenceAliases.map(key => prefs[key]).find(Boolean);
  const setPerTitleSourcePreference = useSettingsStore((state) => state.setPerTitleSourcePreference);
  const clearPerTitleSourcePreference = useSettingsStore((state) => state.clearPerTitleSourcePreference);
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);

  React.useEffect(() => {
    request.current?.abort();
    request.current = null;
    setDiscovery(null);
    setDiscovering(false);
    setDiscoveryError(false);
    return () => request.current?.abort();
  }, [sourceId, mangaId, scope, disabledSources]);
  React.useEffect(() => { if (!isOpen) request.current?.abort(); }, [isOpen]);

  async function discover() {
    if (request.current || discovering) return;
    const controller = new AbortController();
    request.current = controller;
    const ownerRevision = getReadingOwnerRevision();
    const valid = () => !controller.signal.aborted && !isLocalReadingOwnerInvalidated() && getReadingOwnerRevision() === ownerRevision && sourceReadScope(useSettingsStore.getState()) === scope;
    setDiscovering(true);
    setDiscoveryError(false);
    const verified: CanonicalSourceIdentity[] = [];
    const candidates: Array<CanonicalSourceIdentity & { title: string }> = [];
    let partial = false;
    try {
      try {
        const rows = await apiClient.libraryMappings([{ sourceId, mangaId }], controller.signal);
        const ids = new Set(rows.filter(row => row.sourceId === sourceId && row.mangaId === mangaId).map(row => row.canonicalId));
        if (ids.size === 1) verified.push(...rows.filter(row => ids.has(row.canonicalId)).map(({ sourceId, mangaId }) => ({ sourceId, mangaId })));
      } catch { partial = true; }
      if (!valid()) return;
      const sourceIds = [...new Set(resolveQuickSearchScope(getAllSourceMetadata(), disabledSources, null, hideNsfw).sourceIds)].filter(id => id !== sourceId);
      const normalized = normalizeWorkTitle(title);
      for (let offset = 0; offset < sourceIds.length; offset += 32) {
        if (!valid()) return;
        const ids = sourceIds.slice(offset, offset + 32);
        try {
          const result = await apiClient.searchGlobal(title, ids, 1, hideNsfw, undefined, { signal: controller.signal });
          for (const id of ids) {
            const row = result.resultsBySource[id];
            if (!row || row.error || row.partial) partial = true;
            for (const manga of (row?.results ?? [])) {
              if (!isContentVisible(manga, hideNsfw, id)) continue;
              const evidence = manga.verifiedCatalogIdentity;
              if (evidence?.refs.some(ref => ref.sourceId === sourceId && ref.mangaId === mangaId) && evidence.refs.some(ref => ref.sourceId === id && ref.mangaId === manga.id)) {
                verified.push(...evidence.refs);
              } else if (normalizeWorkTitle(manga.title) === normalized) {
                candidates.push({ sourceId: id, mangaId: manga.id, title: manga.title });
              }
            }
          }
        } catch { partial = true; }
      }
      if (valid()) setDiscovery({ verified, candidates, partial, ownerRevision });
    } catch { if (valid()) setDiscoveryError(true); }
    finally { if (request.current === controller) { request.current = null; setDiscovering(false); } }
  }

  const currentSourceName = getSourceMetadata(sourceId)?.name || "Sumber";
  const isCurrentPreferred = perTitlePref ? perTitlePref === sourceId : false;

  const linkedSources = (verifiedGroup?.sourceBindings ?? []).filter(linked => {
    if (linked.sourceId === sourceId && areSameSourceMangaIds(sourceId, linked.mangaId, mangaId,
        verifiedGroup?.sourceBindings.filter(ref => ref.sourceId === sourceId).map(ref => ref.mangaId))) return false;
    const source = getSourceMetadata(linked.sourceId);
    if (!source) return false;
    if (!isWorkContentVisible({ ...linked, hideNsfw, explicitNsfwRefs })) return false;
    return true;
  }).map(ref => ({ ...ref, available: isCanonicalBindingAvailable(ref, disabledSources) }));
  function latest(ref: CanonicalSourceIdentity) {
    const ids = Object.values(history).filter(item => item.sourceId === ref.sourceId).map(item => item.mangaId);
    return Object.values(history).filter(item => item.sourceId === ref.sourceId &&
      areSameSourceMangaIds(ref.sourceId, item.mangaId, ref.mangaId, ids)).sort((a,b) => b.readAt - a.readAt)[0];
  }
  function progressLabel(ref: CanonicalSourceIdentity) {
    const cursor = latest(ref);
    return cursor ? `${cursor.chapterTitle || "Chapter belum diketahui"}${typeof cursor.progressPercent === "number" ? ` · ${Math.round(cursor.progressPercent)}%` : " · Progres belum diketahui"}` : "Belum ada riwayat baca";
  }
  const handleSetPreferred = (targetSourceId: string) => {
    if (perTitlePref === targetSourceId) {
      for (const key of preferenceAliases) clearPerTitleSourcePreference(key);
      toast.success("Pilihan sumber diatur ulang", { description: "Komik ini mengikuti pengaturan umum." });
    } else {
      setPerTitleSourcePreference(titleKey, targetSourceId);
      const targetName = getSourceMetadata(targetSourceId)?.name || "Sumber";
      toast.success("Sumber utama diperbarui", { description: `${targetName} untuk ${title}` });
    }
  };

  return (
    <>
      {open === undefined && <Button
        type="button"
        variant={isCurrentPreferred ? "accent" : "secondary"}
        onClick={() => setIsOpen(true)}
        className={cn(
          "max-w-full gap-1.5 px-2.5 text-xs",
          isTemporaryFallback && "bg-status-warning-bg text-status-warning-fg"
        )}
      >
        <Compass size={13} weight="regular" />
        <span className="truncate">{currentSourceName}</span>
        {isCurrentPreferred && (
          <Star size={12} weight="fill" className="text-accent" />
        )}
        {isTemporaryFallback && (
          <span className="text-xs bg-status-warning-fg/15 px-1.5 py-0.5 rounded-md font-semibold">
            Sementara
          </span>
        )}
      </Button>}

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-md max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <Compass size={20} weight="regular" className="text-accent" />
              <span>Sumber Bacaan</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-text-muted">
              Pilih sumber utama untuk judul ini. Preferensi berlaku untuk semua sumber yang terverifikasi sebagai karya yang sama.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 pt-2">
            {/* Current Active Source */}
            <div className="flex flex-col items-start gap-3 p-3 rounded-xl bg-surface-raised border border-border-default/60">
              <div className="flex flex-col">
                <span className="text-sm font-bold text-text-primary flex flex-wrap items-center gap-1.5">
                  {currentSourceName}
                  <span className="text-xs whitespace-nowrap px-2 py-0.5 rounded-md bg-accent/15 text-accent font-semibold border border-accent/20">
                    Sedang Dibuka
                  </span>
                </span>
                <span className="text-xs text-text-muted mt-0.5">
                  Digunakan untuk membaca judul ini
                </span>
                <span className="text-xs text-text-muted">{progressLabel({ sourceId, mangaId })}</span>
              </div>

              <Button
                size="sm"
                variant={isCurrentPreferred ? "primary" : "outline"}
                disabled={!isCanonicalBindingAvailable({ sourceId, mangaId }, disabledSources)}
                onClick={() => handleSetPreferred(sourceId)}
                className="text-xs min-h-11 px-3 rounded-sm gap-1.5"
              >
                <Star size={14} weight={isCurrentPreferred ? "fill" : "regular"} />
                <span>{isCurrentPreferred ? "Pilihan Utama" : "Jadikan Pilihan"}</span>
              </Button>
            </div>

            {/* Linked Alternates */}
            {linkedSources.length > 0 ? (
              <div className="flex flex-col gap-2 mt-2">
                <span className="text-xs font-semibold text-text-muted px-1">
                  Sumber lain
                </span>

                {linkedSources.map((linked) => {
                  const linkedName = getSourceMetadata(linked.sourceId)?.name || "Sumber lain";
                  const isPref = perTitlePref === linked.sourceId;
                  const cursor = latest(linked);

                  return (
                    <div
                      key={`${linked.sourceId}::${linked.mangaId}`}
                      className="flex flex-col items-start gap-3 p-3 rounded-xl bg-surface-base border border-border-subtle hover:border-border-default transition-all"
                    >
                      <div className="flex flex-col">
                        <span className="text-sm font-bold text-text-primary flex flex-wrap items-center gap-1.5">
                          {linkedName}
                          <span className="text-xs whitespace-nowrap px-1.5 py-0.5 rounded-md bg-surface-raised text-text-muted font-medium border border-border-subtle">
                            {getMatchLabel("CONFIRMED")}
                          </span>
                        </span>
                        <span className="text-xs text-text-muted">{progressLabel(linked)}</span>
                        <span className="text-xs text-text-muted">{!linked.available ? "Sumber tidak tersedia atau dinonaktifkan" : "Ketersediaan chapter belum diperiksa"}</span>
                        {linked.available && <Link
                          href={getMangaDetailHref(linked.sourceId, linked.mangaId, returnTo)}
                          className="text-xs text-accent hover:underline flex items-center gap-1 mt-0.5"
                          onClick={() => setIsOpen(false)}
                        >
                          <span>Buka versi ini</span>
                          <ArrowRight size={10} weight="regular" />
                        </Link>}
                        {linked.available && cursor?.chapterId && <Link className="text-xs text-accent underline" href={getReaderHref(cursor.sourceId, cursor.mangaId, cursor.chapterId, returnTo)} onClick={() => setIsOpen(false)}>Lanjut dari riwayat sumber ini</Link>}
                      </div>

                      <Button
                        size="sm"
                        variant={isPref ? "primary" : "outline"}
                        disabled={!linked.available}
                        onClick={() => handleSetPreferred(linked.sourceId)}
                        className="text-xs min-h-11 px-3 rounded-sm gap-1.5"
                      >
                        <Star size={14} weight={isPref ? "fill" : "regular"} />
                        <span>{isPref ? "Pilihan Utama" : "Jadikan Pilihan"}</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-text-muted px-1 py-2">
                Belum ada sumber lain yang terhubung untuk judul ini.
              </p>
            )}
            <Button variant="outline" disabled={discovering} onClick={() => void discover()}>{discovering ? "Memeriksa sumber…" : discovery ? "Periksa ulang sumber" : "Cari sumber lain"}</Button>
            {discoveryError && <p role="alert" className="text-xs text-text-muted">Pemeriksaan gagal. Coba lagi.</p>}
            {discovery?.partial && <p role="status" className="text-xs text-text-muted">Sebagian sumber belum dapat diperiksa.</p>}
            {discovery?.candidates.filter(candidate => !linkedSources.some(ref => ref.sourceId === candidate.sourceId && ref.mangaId === candidate.mangaId)).map(candidate => (
              <div key={`${candidate.sourceId}:${candidate.mangaId}`} className="rounded-xl border border-border-subtle p-3 text-sm">
                <p className="font-semibold">{candidate.title}</p>
                <p className="text-xs text-text-muted">{getSourceMetadata(candidate.sourceId)?.name ?? candidate.sourceId} · Belum terverifikasi sebagai judul yang sama</p>
                <Link className="inline-flex min-h-11 items-center text-accent underline" href={getMangaDetailHref(candidate.sourceId, candidate.mangaId, returnTo)} onClick={() => setIsOpen(false)}>Buka detail untuk periksa</Link>
              </div>
            ))}
            {onReviewCandidates && <Button variant="outline" onClick={() => { setIsOpen(false); onReviewCandidates(); }}>Tinjau kemungkinan judul sama</Button>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
