import { Skeleton } from "@/components/ui/skeleton"

export function MangaCardSkeleton({ variant = "grid" }: { variant?: "grid" | "list" | "editorial" | "shelf" | "history" | "schedule" | "leaderboard" | "compact" }) {
  if (variant === "history" || variant === "schedule") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-3 rounded-xl border border-ink-hairline bg-surface-raised p-3">
        <div className="flex items-start gap-3">
          <Skeleton className="aspect-manga w-17 shrink-0 rounded-md sm:w-19" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
        <div className="flex items-center gap-3">
          {variant === "history" ? (
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-1.5 w-full" />
            </div>
          ) : <Skeleton className="h-11 flex-1" />}
          <Skeleton className="h-11 w-24 shrink-0" />
        </div>
      </div>
    )
  }

  if (variant === "leaderboard") {
    // Mirrors the open LeaderboardRow rather than introducing an enclosed card shell.
    return (
      <div className="flex min-h-16 items-center gap-3 border-b border-border-subtle/70 px-1 py-1.5 sm:py-2 w-full">
        <Skeleton className="w-8 h-8 shrink-0 rounded-xs" />
        <Skeleton className="h-15 w-10 shrink-0 rounded-xs" />
        <div className="flex-1 flex flex-col justify-center gap-2 py-0.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      </div>
    )
  }

  const list = variant === "list" || variant === "compact" || variant === "editorial";
  return (
    <div className={list
      ? "manga-card-list flex min-w-0 gap-2.5 border-b border-ink-hairline pb-4"
      : "flex min-w-0 flex-col gap-2"}
    >
      <Skeleton className={list ? "aspect-manga w-[var(--manga-list-cover-width)] shrink-0 self-start rounded-md" : "aspect-manga w-full rounded-md"} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-3.5 w-1/2" />
        <Skeleton className="h-3.5 w-2/3" />
      </div>
    </div>
  );
}
