"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, DownloadSimple } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { useMounted } from "@/shared/hooks/use-mounted";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { getCanonicalSavedDetailHref } from "@/shared/lib/routes";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { canonicalSourceKey, groupVerifiedCatalogEntries } from "@/shared/lib/canonical-identity";
import {
  buildHistoryCatalogEntries,
  collectExplicitNsfwRefs,
  findSavedWorkGroup,
  isWorkContentVisible,
  resolveCanonicalResumeHref,
  resolveVerifiedWorkResume,
} from "@/shared/lib/work-resolution";
import { MangaSourceSelector } from "./manga-source-selector";
import { CatalogDetailSummary } from "./catalog-detail-summary";
import { CatalogBackButton } from "./catalog-back-button";
import { PageContainer } from "@/components/ui/page-container";

export function CanonicalSavedDetailView({ savedTitleId }: { savedTitleId: string }) {
  const mounted = useMounted();
  const router = useRouter();
  const overlay = useLibraryIdentityStore(state => state.overlay);
  const libraryItems = useLibraryStore(state => state.items);
  const storedItem = useLibraryStore(state => state.getLibraryItemById(savedTitleId));
  const historyItems = useHistoryStore(state => state.items);
  const downloads = useDownloadStore(state => state.downloads);
  const perTitlePrefs = useSettingsStore(state => state.perTitleSourcePreferences);
  const disabledSources = useSourcePreferencesStore(state => state.disabledSources);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const { status: nsfwStatus, ids: nsfwSourceIds } = useNsfwSourceIds();
  const [offline, setOffline] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const updateNetwork = () => setOffline(navigator.onLine === false);
    updateNetwork();
    window.addEventListener("online", updateNetwork);
    window.addEventListener("offline", updateNetwork);
    return () => {
      window.removeEventListener("online", updateNetwork);
      window.removeEventListener("offline", updateNetwork);
    };
  }, []);

  const groups = React.useMemo(() => {
    // Include history-only works: viewing a canonical History cover must not
    // silently require the work to be bookmarked first.
    return groupVerifiedCatalogEntries([
      ...Object.values(libraryItems),
      ...buildHistoryCatalogEntries(historyItems),
    ], { overlay });
  }, [libraryItems, historyItems, overlay]);
  const group = findSavedWorkGroup(groups, savedTitleId, storedItem);
  const mayShow = (sourceId: string, isNsfw?: boolean) =>
    isWorkContentVisible({
      sourceId,
      item: isNsfw !== undefined ? { isNsfw } : undefined,
      hideNsfw,
      nsfwStatus,
      nsfwSourceIds,
    });

  const explicitNsfwRefs = collectExplicitNsfwRefs([
    ...Object.values(libraryItems),
    ...Object.values(historyItems),
  ]);
  if (!mounted || (hideNsfw && nsfwStatus === "LOADING")) {
    return (
      <div className="mx-auto max-w-3xl p-5 text-text-muted">
        <h1 className="sr-only">Detail katalog</h1>
        <p role="status">Memuat katalog…</p>
      </div>
    );
  }

  const visibleMembers = group?.members.filter(member => mayShow(member.sourceId, member.isNsfw)) ?? [];
  if (!group || visibleMembers.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10 space-y-3">
        <h1 className="text-xl font-semibold text-text-primary">Katalog tidak tersedia</h1>
        <p className="text-sm text-text-secondary">Judul tidak ditemukan di Library pada perangkat ini, atau tidak bisa ditampilkan dengan filter konten saat ini.</p>
        <CatalogBackButton fallback="/bookmark?tab=collection" />
      </div>
    );
  }

  const selected = visibleMembers.find(member => member === storedItem) ??
    visibleMembers.find(member => `${member.sourceId}::${member.mangaId}` === savedTitleId) ??
    visibleMembers[0];

  // A safe primary must not expose a known-adult alternate from the same
  // general-purpose provider through a confirmed linkedSources entry.
  const preliminarySafeKeys = new Set(
    group.sourceBindings
      .filter((ref) =>
        isWorkContentVisible({
          sourceId: ref.sourceId,
          mangaId: ref.mangaId,
          hideNsfw,
          nsfwStatus,
          nsfwSourceIds,
          explicitNsfwRefs,
        })
      )
      .map((ref) => canonicalSourceKey(ref.sourceId, ref.mangaId))
  );
  const cachedChapters = Object.values(downloads).filter(
    (item) =>
      item.status === "downloaded" &&
      preliminarySafeKeys.has(canonicalSourceKey(item.sourceId, item.mangaId))
  );
  const {
    availableBindings: available,
    preferredSourceId,
    preferenceConflict: legacyConflict,
    decision,
    canResume,
  } = resolveVerifiedWorkResume({
    group,
    perTitlePrefs,
    historyItems,
    disabledSources,
    hideNsfw,
    nsfwStatus,
    nsfwSourceIds,
    explicitNsfwRefs,
    deviceOffline: offline,
    cachedSourceRefs: cachedChapters,
    selectedMember: selected,
  });
  const returnTo = getCanonicalSavedDetailHref(savedTitleId);
  const resume = () => {
    if (decision.action === "resume") {
      const href = resolveCanonicalResumeHref(decision, returnTo, returnTo);
      if (beginNavigationIntent(href)) router.push(href);
    }
  };

  return (
    <PageContainer className="max-w-7xl pb-28">
      <CatalogBackButton fallback="/bookmark?tab=collection" />
      <CatalogDetailSummary
        title={selected.title}
        author={selected.author}
        coverUrl={selected.coverUrl}
        sourceId={selected.sourceId}
        mangaId={selected.mangaId}
        actions={<>
            {canResume && decision.action === "resume" && (
              <Button type="button" variant="primary" onClick={resume} className="min-h-11 gap-2">
                <BookOpen size={17} aria-hidden="true" /> {decision.chapterId ? "Lanjut baca" : "Buka komik"}
              </Button>
            )}
            {!offline && <MangaSourceSelector sourceId={selected.sourceId} mangaId={selected.mangaId}
              title={selected.title} verifiedSources={available} returnTo={returnTo} />}
            {(offline || cachedChapters.length > 0) && (
              <Button asChild variant={offline && !canResume ? "primary" : "outline"} className="min-h-11 gap-2">
                <Link href="/downloads"><DownloadSimple size={17} aria-hidden="true" /> Buka unduhan</Link>
              </Button>
            )}
        </>}
      >
          {decision.action === "unavailable" && <p role="status">Chapter terakhir belum tersedia. Riwayatmu tetap tersimpan.</p>}
          {offline && <p role="status">Perangkat sedang offline.</p>}
          {!offline && available.length === 0 && <p>Belum ada sumber yang dapat dibuka.</p>}
          {!offline && available.length > 0 && legacyConflict && <p className="text-status-warning-fg">
            Ada beberapa sumber utama dari riwayat lama. Pilih satu untuk katalog ini.
          </p>}
          {!offline && available.length > 0 && !legacyConflict && preferredSourceId && decision.action === "pick-source" &&
            <p className="text-status-warning-fg">Sumber utama belum tersedia. Pilihan utama tetap disimpan.</p>}
      </CatalogDetailSummary>
    </PageContainer>
  );
}
