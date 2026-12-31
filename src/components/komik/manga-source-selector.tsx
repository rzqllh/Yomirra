"use client";

import * as React from "react";
import { apiClient } from "@/shared/api-client";
import { getAllSourceMetadata } from "@/shared/sources/source-registry";
import { resolveQuickSearchScope } from "@/shared/sources/discovery-source-policy";
import { normalizeWorkTitle } from "@/shared/lib/library-deduplication";
import { isContentVisible, sourceReadScope } from "@/shared/sources/content-policy";
import { getReadingOwnerRevision, isLocalReadingOwnerInvalidated } from "@/shared/lib/local-data-owner";
import { Compass, Check } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useHistoryStore } from "@/shared/store/history-store";
import { useVerifiedSourceGroup } from "@/shared/hooks/use-verified-source-group";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { getMangaDetailHref } from "@/shared/lib/routes";
import type { CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { areSameSourceMangaIds } from "@/shared/lib/source-identity";
import { useLibraryStore } from "@/shared/store/library-store";
import { canonicalGroupPreferenceKey, canonicalGroupPreferenceAliases } from "@/shared/lib/canonical-identity";
import { useSettingsStore } from "@/shared/store/settings-store";
import { resolveSourceMetadata as getSourceMetadata, isCanonicalBindingAvailable, collectExplicitNsfwRefs, isWorkContentVisible } from "@/shared/lib/work-resolution";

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
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  alternatives?: readonly CanonicalSourceIdentity[];
  replaceDetail?: boolean;
}

export function MangaSourceSelector({
  sourceId,
  mangaId,
  title,
  isTemporaryFallback = false,
  verifiedSources, open, onOpenChange, returnTo, triggerRef, replaceDetail = false,
}: MangaSourceSelectorProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const isOpen = open ?? internalOpen;
  const setIsOpen = onOpenChange ?? setInternalOpen;
  const history = useHistoryStore(state => state.items);

  const savedItems = useLibraryStore((state) => state.items);
  const libraryItem = useLibraryStore((state) =>
    state.getLibraryItem(sourceId, mangaId) || state.resolveBySourceRef(sourceId, mangaId)
  );
  const [discoveryResult, setDiscovery] = React.useState<{ verified: CanonicalSourceIdentity[]; workId?: string; partial: boolean; ownerRevision: number } | null>(null);
  const discovery = discoveryResult?.ownerRevision === getReadingOwnerRevision() && !isLocalReadingOwnerInvalidated() ? discoveryResult : null;
  const [discovering, setDiscovering] = React.useState(false);
  const [discoveryError, setDiscoveryError] = React.useState(false);
  const openedAt = React.useRef<number | null>(null);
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
  const button = React.useRef<HTMLButtonElement>(null);
  const cursorDescriptionPrefix = React.useId();
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);

  React.useEffect(() => {
    request.current?.abort();
    request.current = null;
    setDiscovery(null);
    setDiscovering(false);
    setDiscoveryError(false);
    return () => request.current?.abort();
  }, [sourceId, mangaId, scope, disabledSources]);


  const discover = React.useCallback(async () => {
    if (request.current || isLocalReadingOwnerInvalidated()) return;
    const controller = new AbortController();
    request.current = controller;
    const ownerRevision = getReadingOwnerRevision();
    const valid = () => !controller.signal.aborted && !isLocalReadingOwnerInvalidated() && getReadingOwnerRevision() === ownerRevision && sourceReadScope(useSettingsStore.getState()) === scope && useSourcePreferencesStore.getState().disabledSources === disabledSources;
    setDiscovering(true);
    setDiscoveryError(false);
    const verified: CanonicalSourceIdentity[] = [];
    const candidates: Array<CanonicalSourceIdentity & { title: string }> = [];
    let partial = false;
    const anchor = { sourceId, mangaId };
    const evidenceIds = new Set<string>();
    const rows: Array<CanonicalSourceIdentity & { canonicalId: string }> = [];
    try {
      try {
        rows.push(...await apiClient.libraryMappings([anchor], controller.signal));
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
                evidenceIds.add(evidence.workId);
                verified.push(...evidence.refs);
              } else if (normalizeWorkTitle(manga.title) === normalized) {
                candidates.push({ sourceId: id, mangaId: manga.id, title: manga.title });
              }
            }
          }
        } catch { partial = true; }
      }
      // A title hit is only a lookup key. Require one common authoritative ID
      // and reject contradictory mirrors before exposing a persistent choice.
      for (let offset = 0; offset < candidates.length; offset += 99) {
        if (!valid()) return;
        const refs = candidates.slice(offset, offset + 99).map(({ sourceId, mangaId }) => ({ sourceId, mangaId }));
        try { rows.push(...await apiClient.libraryMappings([anchor, ...refs], controller.signal)); }
        catch { partial = true; }
      }
      if (!valid()) return;
      const idsFor = (ref: CanonicalSourceIdentity) => new Set(rows.filter(row =>
        row.sourceId === ref.sourceId && row.mangaId === ref.mangaId).map(row => row.canonicalId));
      const ids = idsFor(anchor);
      const [canonicalId] = ids;
      const matches = rows.filter(row => row.canonicalId === canonicalId);
      if (ids.size > 1 || matches.some(row => idsFor(row).size > 1) || evidenceIds.size > 1) {
        setDiscoveryError(true);
        return;
      }
      const mapped = matches.filter((row, index) => matches.findIndex(other =>
        other.sourceId === row.sourceId && other.mangaId === row.mangaId) === index)
        .map(({ sourceId, mangaId }) => ({ sourceId, mangaId }));
      // Distinct authorities can identify the same work with different keys.
      // Do not bridge their unrelated candidates via a shared anchor.
      const refs = mapped.length > 1 ? mapped : verified;
      setDiscovery({ verified: refs, partial, ownerRevision,
        workId: mapped.length > 1 ? canonicalId : [...evidenceIds][0] });
    } catch { if (valid()) setDiscoveryError(true); }
    finally { if (request.current === controller) { request.current = null; setDiscovering(false); } }
  }, [sourceId, mangaId, title, scope, disabledSources, hideNsfw]);

  React.useEffect(() => {
    if (isOpen) {
      openedAt.current = getReadingOwnerRevision();
      void discover();
    }
    return () => {
      openedAt.current = null;
      request.current?.abort();
      request.current = null;
    };
  }, [discover, isOpen]);

  const currentSourceName = getSourceMetadata(sourceId)?.name || "Sumber";


  const linkedSources = (verifiedGroup?.sourceBindings ?? []).filter(linked => {
    if (linked.sourceId === sourceId && areSameSourceMangaIds(sourceId, linked.mangaId, mangaId,
        verifiedGroup?.sourceBindings.filter(ref => ref.sourceId === sourceId).map(ref => ref.mangaId))) return false;
    const source = getSourceMetadata(linked.sourceId);
    if (!source) return false;
    if (!isWorkContentVisible({ ...linked, hideNsfw, explicitNsfwRefs })) return false;
    return true;
  }).map(ref => ({ ...ref, available: isCanonicalBindingAvailable(ref, disabledSources) }));
  const rows = [{ sourceId, mangaId }, ...linkedSources].filter((ref, index, all) =>
    all.findIndex(other => ref.sourceId === other.sourceId && ref.mangaId === other.mangaId) === index &&
    isCanonicalBindingAvailable(ref, disabledSources) &&
    isWorkContentVisible({ ...ref, hideNsfw, explicitNsfwRefs }));
  // The checkmark identifies the source actually shown, not a stored preference.
  const checked = rows.find(ref => ref.sourceId === sourceId && ref.mangaId === mangaId);
  function choose(event: React.MouseEvent<HTMLAnchorElement>, ref: CanonicalSourceIdentity) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (isLocalReadingOwnerInvalidated() || openedAt.current !== getReadingOwnerRevision() ||
        sourceReadScope(useSettingsStore.getState()) !== scope ||
        !isCanonicalBindingAvailable(ref, useSourcePreferencesStore.getState().disabledSources)) {
      event.preventDefault();
      setIsOpen(false);
      return;
    }
    const verified = rows.some(row => row.sourceId === ref.sourceId && row.mangaId === ref.mangaId);
    if (verified) {
      if (discovery?.workId && discovery.verified.length > 1 && discovery.verified.every(candidate =>
        verifiedGroup?.sourceBindings.some(row => row.sourceId === candidate.sourceId && row.mangaId === candidate.mangaId))) {
        useLibraryStore.getState().recordVerifiedCatalogIdentity(discovery.workId, discovery.verified);
      }
      if (ref.sourceId !== perTitlePref || !prefs[titleKey]) setPerTitleSourcePreference(titleKey, ref.sourceId);
    }
    if (replaceDetail) beginNavigationIntent(getMangaDetailHref(ref.sourceId, ref.mangaId, returnTo), "replace");
    setIsOpen(false);
  }

  return <>
    {open === undefined && <Button ref={button} type="button" variant="secondary"
      aria-haspopup="dialog" aria-label={`Pilih sumber, ${currentSourceName}`}
      onClick={() => setIsOpen(true)} className="min-h-11 max-w-full gap-2 text-xs">
      <Compass size={16} /><span className="truncate">{currentSourceName}</span>
      {isTemporaryFallback && <span>Sementara</span>}
    </Button>}
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogContent className="max-w-md max-h-[min(85dvh,calc(100dvh-2*max(env(safe-area-inset-top),env(safe-area-inset-bottom))))] p-4"
        onCloseAutoFocus={event => {
          event.preventDefault();
          (triggerRef ?? button).current?.focus({ preventScroll: true });
        }}>
        <DialogHeader className="pr-12">
          <DialogTitle>Pilih sumber</DialogTitle>
          <DialogDescription className="break-words">{title}</DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-border-subtle">
          {rows.map((ref, index) => {
            const current = ref.sourceId === checked?.sourceId && ref.mangaId === checked.mangaId;
            const name = getSourceMetadata(ref.sourceId)?.name ?? ref.sourceId;
            const className = cn("flex min-h-12 w-full items-center justify-between gap-2 px-2 py-2 text-left text-sm hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent", current && "font-bold");
            const cursor = Object.values(history).filter(item =>
              item.sourceId === ref.sourceId && item.mangaId === ref.mangaId && item.chapterId
            ).sort((a, b) => b.readAt - a.readAt)[0];
            const chapter = cursor?.chapterTitle?.trim() || (cursor?.chapterNumber != null && Number.isFinite(cursor.chapterNumber)
              ? `Chapter ${cursor.chapterNumber}` : undefined);
            const cursorDescriptionId = chapter ? `${cursorDescriptionPrefix}-${index}` : undefined;
            const content = <><span className="min-w-0 break-words">{name}
              {chapter && <span id={cursorDescriptionId} className="mt-0.5 block text-xs font-normal text-text-secondary">Terakhir: {chapter}</span>}
            </span>
              {current && <Check aria-hidden="true" size={18} />}</>;
            const key = JSON.stringify([ref.sourceId, ref.mangaId]);
            return current
              ? <button key={key} type="button" className={className} aria-label={name} aria-describedby={cursorDescriptionId} aria-current="true" onClick={() => setIsOpen(false)}>{content}</button>
              : <Link key={key} className={className} aria-label={name} aria-describedby={cursorDescriptionId} replace={replaceDetail} prefetch={false} href={getMangaDetailHref(ref.sourceId, ref.mangaId, returnTo)}
                  onClick={event => choose(event, ref)}>{content}</Link>;
          })}
        </div>
        {discovering ? <p role="status">Mencari sumber…</p> :
          discoveryError || discovery?.partial ? <div role="status">
            Sebagian sumber belum bisa diperiksa.
            <Button variant="ghost" onClick={() => void discover()}>Coba lagi</Button>
          </div> : !rows.length && <p role="status">Belum ada sumber yang tersedia.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
