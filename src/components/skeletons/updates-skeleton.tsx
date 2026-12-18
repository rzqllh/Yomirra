import { MangaCardSkeleton } from "@/components/komik/manga-card-skeleton";
import { cn } from "@/shared/utils/cn";

export interface UpdatesSkeletonProps {
  count?: number;
  className?: string;
}

export function UpdatesSkeleton({ count = 6, className }: UpdatesSkeletonProps) {
  return (
    <div className={cn("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 w-full", className)}>
      {Array.from({ length: count }, (_, index) => (
        <MangaCardSkeleton key={index} variant="schedule" />
      ))}
    </div>
  );
}
