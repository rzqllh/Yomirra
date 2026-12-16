import { Skeleton } from "@/components/ui/skeleton"

export function MangaCardSkeleton({ variant = "grid" }: { variant?: "grid" | "list" | "editorial" | "shelf" | "history" | "leaderboard" | "compact" }) {
  if (variant === "history") {
    // Mirrors Lanjut Baca (variant="progress"): enclosed row, 2:3 cover, 2-tier hierarchy, and slim progress bar.
    return (
      <div className="flex items-center gap-3 sm:gap-3.5 rounded-xl bg-surface-raised p-2.5 sm:p-3 border border-border-subtle shadow-xs w-full">
        <Skeleton className="w-16 sm:w-19 aspect-[2/3] rounded-lg shrink-0" />
        <div className="flex-1 flex flex-col justify-between min-h-24 sm:min-h-28.5 py-0.5 min-w-0">
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-4 w-16 rounded-xs" />
            <Skeleton className="h-4 w-9 rounded-xs" />
          </div>
          <div className="flex flex-col gap-1.5 my-auto">
            <Skeleton className="h-4 w-3/4 rounded-xs" />
            <Skeleton className="h-3.5 w-1/2 rounded-xs" />
          </div>
          <div className="flex flex-col gap-1.5 mt-auto">
            <Skeleton className="h-3 w-28 rounded-xs" />
            <Skeleton className="h-1.5 w-full rounded-xs" />
          </div>
        </div>
        <Skeleton className="size-8 rounded-lg shrink-0 self-start" />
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
    <div className={list ? "koma-card flex min-w-0" : "koma-card flex min-w-0 flex-col"}>
      <Skeleton className={list ? "aspect-manga w-24 shrink-0 self-start sm:w-29" : "aspect-manga w-full"} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3 pb-4">
        <Skeleton className="h-5 w-2/3" />
        <div className="flex min-h-11 flex-col gap-1">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </div>
        <Skeleton className="h-5 w-1/2" />
        {list && <Skeleton className="h-4 w-2/3" />}
      </div>
    </div>
  );
}
