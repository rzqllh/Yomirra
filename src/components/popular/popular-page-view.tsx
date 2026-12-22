"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { WarningCircle, ArrowUpRight } from "@phosphor-icons/react";
import { MangaCard } from "@/components/komik/card";
import { MangaGrid } from "@/components/komik/manga-grid";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import { useSettingsStore } from "@/shared/store/settings-store";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FilterChip } from "@/components/ui/filter-chip";
import { ChipRail } from "@/components/ui/chip-rail";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import {
  aggregatePopularFeeds,
  type PopularSourceFeed,
} from "@/shared/lib/popular-ranking";

import type { MalPopularFeed } from "@/shared/types/mal";
import { useLibraryStore } from "@/shared/store/library-store";
import { groupVerifiedCatalogEntries } from "@/shared/lib/canonical-identity";
import { indexDiscoveryCatalog } from "@/shared/lib/reviewed-catalog";
import { isWorkContentVisible } from "@/shared/lib/work-resolution";
import { MalPopularSection } from "./mal-popular-section";

export interface PopularPageViewProps {
  mal?: MalPopularFeed;
  feeds: PopularSourceFeed[];
}

export function PopularPageView({ feeds: rawFeeds, mal }: PopularPageViewProps) {
  const searchParams = useSearchParams();
  const viewMode = useSettingsStore((state) => state.listingViewMode);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  // Filter before grouping, counting and taking the first 36 slots. A hidden
  // title must not contribute a source binding, a rank or an empty card.
  const feeds = React.useMemo(() => rawFeeds.filter(({ sourceId }) =>
    isWorkContentVisible({ sourceId, hideNsfw, showNonExplicit })
  ).map(feed => ({
    ...feed,
    mangas: feed.mangas.filter(item => isWorkContentVisible({
      sourceId: feed.sourceId, mangaId: item.id, item, hideNsfw, showNonExplicit,
    })),
  })), [rawFeeds, hideNsfw, showNonExplicit]);
  const mode = searchParams?.get("tab") === "mal" ? "mal" : "local";
  const localTabRef = React.useRef<HTMLButtonElement>(null);
  const selectedSourceId = searchParams?.get("source") ?? "all";

  const setUrlParam = (name: string, value?: string) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    window.history.replaceState(null, "", url);
  };
  const setMode = (value: string) => setUrlParam("tab", value === "mal" ? value : undefined);
  const setSelectedSourceId = (value: string) => setUrlParam("source", value === "all" ? undefined : value);

  const saved = useLibraryStore(state => state.items);
  const verifiedIndex = React.useMemo(() => indexDiscoveryCatalog(groupVerifiedCatalogEntries(Object.values(saved).filter(item => item.isBookmarked !== false))), [saved]);
  const aggregated = React.useMemo(() => aggregatePopularFeeds(feeds, verifiedIndex), [feeds, verifiedIndex]);
  const selectedFeed = React.useMemo(() => {
    if (selectedSourceId === "all") return null;
    return feeds.find((feed) => feed.sourceId === selectedSourceId) ?? null;
  }, [feeds, selectedSourceId]);

  if (feeds.length === 0 && !mal) {
    return (
      <div className="py-20">
        <EmptyState
          title="Belum ada sumber aktif"
          description="Aktifkan setidaknya satu sumber bacaan di menu Sumber untuk melihat peringkat populer."
          action={
            <Button asChild variant="outline" className="mt-4">
              <Link href="/sources">Kelola sumber</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const heading = selectedFeed ? `Populer di ${selectedFeed.sourceName}` : "Peringkat lintas sumber";

  const ranking = selectedFeed
    ? selectedFeed.mangas.map((manga) => ({ manga, sourceId: selectedFeed.sourceId, sourceBindings: undefined }))
    : aggregated;
  const emptyTitle = selectedFeed
    ? selectedFeed.loadFailed
      ? `Peringkat dari ${selectedFeed.sourceName} belum bisa dimuat.`
      : `Belum ada data populer dari ${selectedFeed.sourceName}.`
    : feeds.some(feed => !feed.loadFailed) ? "Belum ada komik yang sesuai" : "Peringkat belum bisa dimuat";

  return (
    <Tabs value={mode} onValueChange={(value) => setMode(value as "local" | "mal")} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList
          aria-label="Peringkat populer"
          className="inline-flex h-auto w-full max-w-full flex-nowrap justify-start overflow-x-auto overscroll-x-contain touch-pan-x sm:w-auto"
        >
          <TabsTrigger value="local" ref={localTabRef} className="min-h-11 flex-1 shrink-0 min-w-max">
            Populer di Yomirra
          </TabsTrigger>
          <TabsTrigger value="mal" className="min-h-11 flex-1 shrink-0 min-w-max">
            Tren MyAnimeList
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="mal">
        <MalPopularSection feed={mal} onSwitchToLocal={() => {
          setMode("local");
          localTabRef.current?.focus();
        }} />
      </TabsContent>
      <TabsContent value="local">
        <section aria-labelledby="popular-local-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 id="popular-local-heading" className="min-w-0 wrap-anywhere font-display text-lg font-extrabold leading-snug tracking-tight text-text-primary sm:text-xl">
              {heading}
            </h2>
            <ViewModeToggle />
          </div>
          {feeds.length > 0 && (
            <ChipRail bleed={false} className="snap-x px-1 pt-1 pb-2 sm:flex-wrap sm:overflow-visible sm:touch-auto" role="group" aria-label="Filter sumber komik">
              <FilterChip
                label={`Semua Sumber (${aggregated.length})`}
                selected={!selectedFeed}
                onClick={() => setSelectedSourceId("all")}
                variant={!selectedFeed ? "accent-subtle" : "default"}
              />
              {feeds.map((feed) => (
                <FilterChip
                  key={feed.sourceId}
                  label={
                    feed.loadFailed ? (
                      <>
                        {feed.sourceName}
                        <span className="text-xs text-status-error-fg">Gagal dimuat</span>
                      </>
                    ) : `${feed.sourceName}${feed.mangas.length > 0 ? ` (${feed.mangas.length})` : ""}`
                  }
                  selected={selectedSourceId === feed.sourceId}
                  aria-label={feed.loadFailed ? `${feed.sourceName}, gagal dimuat` : undefined}
                  onClick={() => setSelectedSourceId(feed.sourceId)}
                  variant={selectedSourceId === feed.sourceId ? "accent-subtle" : "default"}
                />
              ))}
            </ChipRail>
          )}

          {selectedFeed && !selectedFeed.loadFailed && selectedFeed.mangas.length > 0 && (
            <Link
              href={`/sources/${selectedFeed.sourceId}?sort=popular`}
              className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-accent transition-colors hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-accent"
            >
              Katalog lengkap
              <ArrowUpRight size={14} weight="bold" aria-hidden="true" />
            </Link>
          )}

          {ranking.length > 0 ? (
            <MangaGrid viewMode={viewMode}>
              {ranking.slice(0, 36).map(({ manga, sourceId, sourceBindings }, index) => (
                <MangaCard
                  key={`${sourceId}::${manga.id}`}
                  variant={viewMode === "compact" ? "list" : "grid"}
                  manga={manga}
                  rank={index + 1}
                  sourceId={sourceId}
                  sourceBindings={sourceBindings}
                  priority={index < 4}
                  index={index}
                  animateReveal
                />
              ))}
            </MangaGrid>
          ) : (
            <EmptyState
              icon={<WarningCircle size={40} weight="duotone" />}
              title={emptyTitle}
              description="Coba muat ulang atau pilih sumber lain."
            />
          )}
        </section>
      </TabsContent>
    </Tabs>
  );
}
