import { HomeHero } from "./home-hero";
import { Skeleton } from "@/components/ui/skeleton";
import { MangaCardSkeleton } from "@/components/komik/manga-card-skeleton";
import { MangaGridSkeleton } from "@/components/komik/manga-grid-skeleton";

function SpotlightSkeleton() {
  return (
    <div className="koma-panel relative flex min-w-0 flex-1 sm:min-h-77.5 lg:min-h-85">
      <div className="koma-clip flex w-full flex-col">
        <div className="editorial-spotlight-slide grid w-full min-w-0 items-start gap-3 p-3 sm:p-4 lg:gap-4">
          <div className="mx-auto flex w-full min-w-0 max-w-44 flex-col gap-2 lg:max-w-60">
            <Skeleton className="aspect-2/3 w-full rounded-xl" />
            <Skeleton className="h-4 w-4/5 rounded-xs"/>
          </div>
          <div className="flex min-w-0 flex-col self-start gap-2 sm:gap-3">
            <Skeleton className="h-6 w-4/5 rounded-xs sm:h-7" />
            <div className="flex flex-wrap gap-2"><Skeleton className="h-6 w-14 rounded-xs"/><Skeleton className="h-6 w-20 rounded-xs"/></div>
            <div className="flex flex-nowrap gap-1.5 overflow-hidden"><Skeleton className="h-6 w-20 shrink-0 rounded-xs"/><Skeleton className="h-6 w-14 shrink-0 rounded-xs"/></div>
            <Skeleton className="h-3 w-full rounded-xs"/><Skeleton className="h-3 w-5/6 rounded-xs"/><Skeleton className="h-3 w-2/3 rounded-xs"/>
            <div className="mt-auto pt-1"><Skeleton className="h-11 w-28 max-w-full rounded-xs"/></div>
          </div>
        </div>
        <div className="flex h-11 items-center justify-center gap-3 pb-2" aria-hidden="true">
          {Array.from({length:8},(_,i)=><Skeleton key={i} className={i===0?"h-2 w-5 rounded-full":"size-2 rounded-full"}/>)}
        </div>
      </div>
    </div>
  );
}

function RankingSkeleton() {
  return (
    <div className="koma-panel @container flex min-w-0 flex-col p-4 pb-6 sm:p-5 sm:pb-6">
      <div className="flex flex-col gap-2 border-b border-ink-hairline pb-3 @lg:flex-row @lg:items-center @lg:justify-between">
        <Skeleton className="h-4 w-36 rounded-xs" />
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Skeleton className="h-11 w-28 rounded-sm" />
          <Skeleton className="h-11 w-28 rounded-sm" />
        </div>
      </div>
      <div className="flex flex-1 flex-col divide-y divide-ink-hairline/50 pt-1 pb-2">
        {Array.from({ length: 5 }).map((_, index) => (
          <div
            key={index}
            className={
              index === 0
                ? "flex min-h-18 flex-1 items-center gap-3 px-1 py-1"
                : "flex min-h-11 flex-1 items-center gap-3 px-1 py-0.5"
            }
          >
            <Skeleton
              className={
                index === 0
                  ? "h-8 w-8 shrink-0 rounded-xs"
                  : "h-6 w-8 shrink-0 rounded-xs"
              }
            />
            <Skeleton
              className={
                index === 0
                  ? "h-16 w-12 shrink-0 rounded-xs"
                  : "h-11 w-7 shrink-0 rounded-xs"
              }
            />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-4/5 rounded-xs" />
              <Skeleton className="h-3 w-2/5 rounded-xs" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function SourceFeedSkeleton() {
  return (
    <div className="pb-16" aria-label="Memuat Beranda">
      <div data-home-loading-section="hero">
        <HomeHero candidates={[]} loadingFallback />
      </div>

      <section
        data-home-loading-section="continue-reading"
        className="mt-5 sm:mt-6"
      >
        <div className="mb-3.5 flex items-center gap-2">
          <Skeleton className="h-5 w-28 rounded-xs" />
        </div>
        <div className="flex w-full gap-3.5 overflow-hidden sm:grid sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div
              key={index}
              className="w-10/12 max-w-xs shrink-0 sm:w-auto sm:max-w-none"
            >
              <MangaCardSkeleton variant="history" />
            </div>
          ))}
        </div>
      </section>

      <section
        data-home-loading-section="spotlight-ranking"
        className="mt-8 flex min-w-0 flex-col gap-3.5 sm:gap-4"
      >
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-5 w-44 rounded-xs" /><Skeleton className="h-5 w-20 rounded-xs"/>
        </div>
        <div className="home-spotlight-grid">
          <SpotlightSkeleton />
          <RankingSkeleton />
        </div>
      </section>

      <section
        data-home-loading-section="recently-updated"
        className="mt-10 sm:mt-11"
      >
        <div className="mb-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-36 rounded-xs" />
          </div>
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-11 w-20 rounded-sm" />
            <Skeleton className="h-11 w-20 rounded-sm" />
          </div>
        </div>

        <MangaGridSkeleton count={5} />
      </section>
    </div>
  );
}
