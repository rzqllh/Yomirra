"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "@phosphor-icons/react";
import { LeaderboardRow } from "@/components/komik/card/leaderboard-row";
import { CustomSelect } from "@/components/ui/custom-select";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useMounted } from "@/shared/hooks/use-mounted";
import { selectSourceLeaderboardEntries } from "./home-feed-selection";
import { cn } from "@/shared/utils/cn";
import type { HomeFeedManga } from "./home-feed-selection";

export interface HomeLeaderboardPanelProps {
  items: HomeFeedManga[];
  title?: string;
  defaultSourceId?: string;
  onSourceChange?: (sourceId: string) => void;
  seeAllHref?: string;
  className?: string;
}

const EMPTY_DISABLED_SOURCES: string[] = [];

export function HomeLeaderboardPanel({
  items,
  title = "Populer di sumber",
  defaultSourceId,
  onSourceChange,
  seeAllHref,
  className,
}: HomeLeaderboardPanelProps) {
  const mounted = useMounted();
  const storedDisabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const disabledSources = mounted ? storedDisabledSources : EMPTY_DISABLED_SOURCES;

  const availableSources = React.useMemo(() => {
    const sources = new Map<string, string>();

    for (const item of items) {
      if (disabledSources.includes(item.sourceId)) continue;
      if (!sources.has(item.sourceId)) {
        sources.set(item.sourceId, item.sourceName);
      }
    }

    return Array.from(sources, ([id, name]) => ({ id, name }));
  }, [items, disabledSources]);

  const [selectedSource, setSelectedSource] = React.useState<string | undefined>(
    defaultSourceId
  );

  const activeSourceId = React.useMemo(() => {
    const availableIds = new Set(availableSources.map((source) => source.id));

    if (selectedSource && availableIds.has(selectedSource)) {
      return selectedSource;
    }

    if (defaultSourceId && availableIds.has(defaultSourceId)) {
      return defaultSourceId;
    }

    return availableSources[0]?.id;
  }, [selectedSource, availableSources, defaultSourceId]);

  const activeSourceName =
    availableSources.find((source) => source.id === activeSourceId)?.name ?? "Sumber";

  const displayItems = React.useMemo(
    () => activeSourceId ? selectSourceLeaderboardEntries(items, activeSourceId) : [],
    [items, activeSourceId]
  );

  const targetSeeAllHref = activeSourceId
    ? `/sources/${activeSourceId}?sort=popular`
    : seeAllHref ?? "/popular";

  return (
    <section
      aria-label={title}
      className={cn(
        "koma-panel relative @container flex h-full min-w-0 flex-col p-4 pb-6 sm:p-5 sm:pb-6",
        className
      )}
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-ink-hairline pb-3 @lg:flex-row @lg:items-center @lg:justify-between">
        <h3 className="min-w-0 font-display text-sm font-extrabold tracking-tight text-text-primary">
          {title}
        </h3>

        <div className="flex min-w-0 items-center justify-between gap-2">
          {availableSources.length > 1 && activeSourceId ? (
            <CustomSelect
              value={activeSourceId}
              onChange={(value) => {
                setSelectedSource(value);
                onSourceChange?.(value);
              }}
              label="Pilih sumber peringkat"
              options={availableSources.map((source) => ({
                value: source.id,
                label: source.name,
              }))}
              buttonClassName="h-11 w-auto min-w-0 max-w-40 gap-1.5 px-2.5 text-xs"
              align="right"
            />
          ) : activeSourceId ? (
            <span className="ink-caption max-w-30 truncate">
              {activeSourceName}
            </span>
          ) : null}

          {activeSourceId && (
            <Link
              href={targetSeeAllHref}
              className="ink-btn ink-btn-secondary group h-11 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs @md:px-3"
            >
              <span>Lihat semua</span>
              <ArrowRight
                size={13}
                weight="regular"
                className="transition-transform group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            </Link>
          )}
        </div>
      </div>

      {displayItems.length > 0 ? (
        <div className="flex flex-1 flex-col pt-1 pb-2">
          {displayItems.map((manga, index) => {
            const rank = index + 1;

            return (
              <LeaderboardRow
                key={`${manga.sourceId}-${manga.id}-${rank}`}
                manga={{ ...manga, rank }}
                sourceId={manga.sourceId}
                density="home"
                emphasized={rank === 1}
              />
            );
          })}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center py-8 text-center">
          <p className="text-xs text-text-muted">
            Belum ada peringkat dari sumber ini.
          </p>
        </div>
      )}
    </section>
  );
}
