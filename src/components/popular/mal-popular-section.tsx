"use client";

import * as React from "react";
import { useSettingsStore } from "@/shared/store/settings-store";
import Image from "next/image";
import type { MalPopularFeed, MalRankingType } from "@/shared/types/mal";
import { getSearchHref } from "@/shared/lib/routes";
import { ArrowRight, Sparkle, ArrowSquareOut, SpinnerGap } from "@phosphor-icons/react";
import { MangaCardLayout } from "@/components/komik/card/manga-card-layout";
import { cn } from "@/shared/utils/cn";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import { MANGA_COMPACT_GRID_CLASS, MANGA_GRID_CLASS, useMangaGridFlow } from "@/components/komik/manga-grid";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states/empty-state";
import { ChipRail } from "@/components/ui/chip-rail";
import { FilterChip } from "@/components/ui/filter-chip";
import { CustomSelect } from "@/components/ui/custom-select";

type FormatFilter = "all" | "manga" | "manhwa" | "manhua";
type SortCriteria = "popularity" | "score" | "favorite" | "title-asc" | "title-desc";
type ReadyFeed = Extract<MalPopularFeed, { status: "ready" }>;

const FORMAT_OPTIONS: { value: FormatFilter; label: string }[] = [
  { value: "all", label: "Semua Format" },
  { value: "manga", label: "Manga" },
  { value: "manhwa", label: "Manhwa" },
  { value: "manhua", label: "Manhua" },
];

const SORT_OPTIONS: { value: SortCriteria; label: string }[] = [
  { value: "popularity", label: "Anggota terbanyak" },
  { value: "score", label: "Skor Tertinggi" },
  { value: "favorite", label: "Paling Difavoritkan" },
  { value: "title-asc", label: "Judul A–Z" },
  { value: "title-desc", label: "Judul Z–A" },
];

function resolveApiRankingType(format: FormatFilter, sort: SortCriteria): MalRankingType {
  if (format === "manhwa") return "manhwa";
  if (format === "manhua") return "manhua";
  if (format === "manga") return "manga";
  if (sort === "score") return "all";
  if (sort === "favorite") return "favorite";
  return "bypopularity";
}

function RankedGrid({ compact, children }: { compact: boolean; children: React.ReactNode }) {
  const gridRef = React.useRef<HTMLOListElement>(null);
  useMangaGridFlow(gridRef, !compact);
  return <ol ref={gridRef} data-listing-motion-scope className={compact ? MANGA_COMPACT_GRID_CLASS : MANGA_GRID_CLASS}>{children}</ol>;
}

export function MalPopularSection({
  feed,
  onSwitchToLocal,
}: {
  feed?: MalPopularFeed;
  onSwitchToLocal?: () => void;
}) {
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const viewMode = useSettingsStore((state) => state.listingViewMode);

  const [loadedFeed, setLoadedFeed] = React.useState<ReadyFeed>();
  const [selectedFormat, setSelectedFormat] = React.useState<FormatFilter>("all");
  const [sortBy, setSortBy] = React.useState<SortCriteria>("popularity");
  const [requestStatus, setRequestStatus] = React.useState<"idle" | "loading" | "error">("idle");
  const targetType = resolveApiRankingType(selectedFormat, sortBy);
  const initialFeed = feed?.status === "ready" ? feed : undefined;
  const activeFeed = loadedFeed?.rankingType === targetType
    ? loadedFeed
    : (initialFeed?.rankingType ?? "bypopularity") === targetType ? initialFeed : undefined;

  // In-memory feed cache by rankingType to enable instant tab switching
  const feedCacheRef = React.useRef<Partial<Record<MalRankingType, ReadyFeed>>>({});
  const requestIdRef = React.useRef(0);

  const loadRankingFeed = React.useCallback(async (targetType: MalRankingType) => {
    const requestId = ++requestIdRef.current;
    if (initialFeed && (initialFeed.rankingType ?? "bypopularity") === targetType) {
      setLoadedFeed(undefined);
      setRequestStatus("idle");
      return;
    }

    const cachedFeed = feedCacheRef.current[targetType];
    if (cachedFeed) {
      setLoadedFeed(cachedFeed);
      setRequestStatus("idle");
      return;
    }

    setLoadedFeed(undefined);
    setRequestStatus("loading");
    try {
      const res = await fetch(`/api/metadata/mal/popular?type=${encodeURIComponent(targetType)}`, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const payload = (await res.json()) as { data?: MalPopularFeed };
        if (payload?.data?.status === "ready" && (payload.data.rankingType ?? targetType) === targetType) {
          const rankedFeed = { ...payload.data, rankingType: targetType };
          if (requestId === requestIdRef.current) {
            feedCacheRef.current[targetType] = rankedFeed;
            setLoadedFeed(rankedFeed);
            setRequestStatus("idle");
          }
          return;
        }
      }
    } catch {
      // Network and response errors share the same retry state.
    }
    if (requestId === requestIdRef.current) setRequestStatus("error");
  }, [initialFeed]);

  const handleFormatSelect = (format: FormatFilter) => {
    if (format === selectedFormat) return;
    setSelectedFormat(format);
    const targetType = resolveApiRankingType(format, sortBy);
    void loadRankingFeed(targetType);
  };

  const handleSortChange = (sort: SortCriteria) => {
    setSortBy(sort);
    const nextType = resolveApiRankingType(selectedFormat, sort);
    if (nextType !== targetType) void loadRankingFeed(nextType);
  };

  const formattedDate = React.useMemo(() => {
    if (!activeFeed) return "";
    try {
      return new Date(activeFeed.fetchedAt).toLocaleDateString("id-ID", {
        dateStyle: "medium",
        timeZone: "Asia/Jakarta",
      });
    } catch {
      return "";
    }
  }, [activeFeed]);

  const visibleWorks = React.useMemo(() => {
    if (!activeFeed) return [];
    let works = activeFeed.works.filter((work) => !hideNsfw || work.nsfw === "white");

    if (selectedFormat !== "all") {
      works = works.filter((w) => w.mediaType === selectedFormat || activeFeed.rankingType === selectedFormat);
    }

    const sorted = [...works];
    switch (sortBy) {
      case "popularity":
        sorted.sort((a, b) => (b.members ?? 0) - (a.members ?? 0) || a.rank - b.rank);
        break;
      case "score":
        sorted.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.rank - b.rank);
        break;
      case "favorite":
        sorted.sort((a, b) => a.rank - b.rank);
        break;
      case "title-asc":
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case "title-desc":
        sorted.sort((a, b) => b.title.localeCompare(a.title));
        break;
      default:
        sorted.sort((a, b) => a.rank - b.rank);
        break;
    }
    return sorted;
  }, [activeFeed, hideNsfw, selectedFormat, sortBy]);

  if (!initialFeed) {
    return (
      <section role="status" className="mx-auto max-w-xl">
        <EmptyState
          variant="compact"
          icon={<Sparkle size={24} weight="regular" />}
          title="Tren MyAnimeList belum terhubung"
          description={
            (feed?.status !== "ready" ? feed?.message : undefined) ??
            "Tren MyAnimeList belum tersedia. Lihat peringkat dari sumber bacaan Yomirra."
          }
          action={
            onSwitchToLocal ? (
              <Button
                type="button"
                variant="primary"
                onClick={onSwitchToLocal}
                className="gap-2 text-sm"
              >
                <span>Jelajahi Populer di Yomirra</span>
                <ArrowRight size={16} />
              </Button>
            ) : undefined
          }
        />
      </section>
    );
  }

  return (
    <section aria-labelledby="mal-popular-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="mal-popular-heading" className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-text-primary">
            Peringkat Global MyAnimeList
          </h2>
          <p className="mt-0.5 text-xs text-text-muted">
            Data resmi MyAnimeList{formattedDate ? ` · ${formattedDate}` : ""}.
          </p>
        </div>
        {requestStatus === "loading" && (
          <div role="status" className="flex items-center gap-1.5 text-xs text-accent font-semibold self-start sm:self-center">
            <SpinnerGap size={16} aria-hidden="true" className="motion-safe:animate-spin" />
            <span>Memperbarui…</span>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 border-b border-ink-hairline pb-3 lg:flex-row lg:items-center lg:justify-between">
        <ChipRail bleed={false} className="min-w-0 px-1 pt-1" role="group" aria-label="Filter format komik">
          {FORMAT_OPTIONS.map((fmt) => (
            <FilterChip
              key={fmt.value}
              label={fmt.label}
              selected={selectedFormat === fmt.value}
              onClick={() => handleFormatSelect(fmt.value)}
              variant={selectedFormat === fmt.value ? "accent-subtle" : "default"}
            />
          ))}
        </ChipRail>

        <div className="flex w-full shrink-0 items-center gap-3 sm:w-auto">
          <ViewModeToggle />
          <span className="hidden shrink-0 text-xs font-medium text-text-muted sm:inline">Urutkan</span>
          <CustomSelect
            value={sortBy}
            onChange={(val) => handleSortChange(val as SortCriteria)}
            options={SORT_OPTIONS}
            label="Urutkan hasil MAL"
            className="min-w-0 flex-1 sm:w-56"
            align="left"
          />
        </div>
      </div>

      {requestStatus === "loading" ? null : requestStatus === "error" ? (
        <div className="ink-error-panel p-8 text-center">
          <p role="status" className="text-sm font-bold">Peringkat untuk pilihan ini gagal dimuat.</p>
          <Button type="button" variant="secondary" className="mt-4" onClick={() => void loadRankingFeed(targetType)}>
            Coba lagi
          </Button>
        </div>
      ) : visibleWorks.length === 0 ? (
        <div role="status">
          <EmptyState
            variant="compact"
            title="Tidak ada judul yang cocok"
            description="Tidak ada judul di data peringkat ini yang cocok dengan filter konten atau format."
          />
        </div>
      ) : (
        <RankedGrid compact={viewMode === "compact"}>
          {visibleWorks.map((work) => (
            <li key={work.malId} className="min-w-0">
              <MangaCardLayout
                variant={viewMode === "compact" ? "list" : "grid"}
                hasMenu={viewMode === "compact"}
                title={work.title}
                rank={work.rank}
                score={work.score}
                link={{
                  href: getSearchHref(work.title),
                  "aria-label": `Cari ${work.title} di sumber bacaan`,
                }}
                cover={work.coverUrl ? (
                  <Image unoptimized src={work.coverUrl} alt="" fill loading="lazy" className="object-cover" />
                ) : (
                  <span className="flex h-full items-center justify-center p-2 text-center text-xs text-text-secondary">
                    Sampul tidak tersedia
                  </span>
                )}
                metadata={<span className="text-xs font-bold text-accent">MyAnimeList</span>}
                chapter={work.members !== null && `${work.members.toLocaleString("id-ID")} anggota`}
              >
                <a
                  href={`https://myanimelist.net/manga/${work.malId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Buka ${work.title} di MyAnimeList`}
                  title="Buka di MyAnimeList"
                  className={cn(
                    "absolute z-10 inline-flex size-11 items-center justify-center rounded-sm text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent",
                    viewMode === "compact"
                      ? "top-0 right-0"
                      : "top-1.5 right-1.5 border border-ink-hairline bg-surface-raised"
                  )}
                >
                  <ArrowSquareOut size={16} aria-hidden="true" />
                </a>
              </MangaCardLayout>
            </li>
          ))}
        </RankedGrid>
      )}

      <div className="flex justify-end pt-2">
        <a
          href="https://myanimelist.net/topmanga.php?type=bypopularity"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-accent transition-colors underline"
        >
          <span>Sumber data peringkat: MyAnimeList Top Manga</span>
          <ArrowSquareOut size={13} />
        </a>
      </div>
    </section>
  );
}
