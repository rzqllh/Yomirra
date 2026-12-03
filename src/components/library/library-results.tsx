"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { motion, LayoutGroup, useReducedMotion } from "motion/react";
import {
  SmileySad,
  Books,
  MagnifyingGlass,
  Check,
  HardDrives
} from "@phosphor-icons/react";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MANGA_GRID_CLASS, MANGA_COMPACT_GRID_CLASS } from "@/components/komik/manga-grid";
import { ShelfCard } from "@/components/komik/card";
import { CompactCard } from "@/components/komik/card/compact-card";
import { MangaGridSkeleton } from "@/components/komik/manga-grid-skeleton";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationNext10,
  PaginationPrevious10,
  PaginationEllipsis
} from "@/components/ui/pagination";
import { cn } from "@/shared/utils/cn";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { getCatalogErrorMessage, shouldChangeCatalogSource } from "@/shared/sources/catalog-error-message";
import { transitions } from "@/shared/lib/motion/tokens";

export interface LibraryResultsProps {
  isDisabled: boolean;
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  isFetching: boolean;
  refetch: () => void;
  mangas: any[];
  viewMode: "grid" | "list" | "compact";
  activeSourceId: string;
  sourceOptions?: { value: string; label: string }[];
  onSourceChange?: (sourceId: string) => void;
  libraryItems: Record<string, any>;
  selectedCollections: string[];
  selectedGenres: string[];
  excludedGenres: string[];
  selectedFormats: string[];
  selectedStatuses: string[];
  selectedReadingStatuses: string[];
  query: string;
  page: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  hasNextPage?: boolean;
  partial?: boolean;
  onResetFilters: () => void;

  // Selection mode props
  isSelectionMode?: boolean;
  selectedItems?: Set<string>;
  onToggleSelectItem?: (key: string) => void;
}

export function LibraryResults({
  isDisabled,
  isLoading,
  isError,
  error,
  isFetching,
  refetch,
  mangas,
  viewMode,
  activeSourceId,
  sourceOptions,
  onSourceChange,
  libraryItems: _libraryItems,
  selectedCollections,
  selectedGenres,
  excludedGenres,
  selectedFormats,
  selectedStatuses,
  selectedReadingStatuses,
  query,
  page,
  setPage,
  hasNextPage,
  partial,
  onResetFilters,
  isSelectionMode,
  selectedItems,
  onToggleSelectItem,
}: LibraryResultsProps) {
  const router = useRouter();
  const reducedMotion = useReducedMotion();

  const disabledSources = useSourcePreferencesStore((s) => s.disabledSources);
  const allSources = React.useMemo(() => dynamicSourceRegistry.getAll(), []);
  const hasIncludedSources = allSources.length === 0 || allSources.some((s) => !disabledSources.includes(s.id));

  if (!hasIncludedSources) {
    return (
      <EmptyState
        icon={<HardDrives size={40} className="text-text-muted" weight="duotone" />}
        title="Belum ada sumber aktif"
        description="Pilih sumber yang mau tampil di Beranda, Jelajah, dan Populer."
        action={
          <Button onClick={() => router.push("/sources")} variant="outline" className="mt-4 rounded-xl shadow-sm font-bold">
            Atur sumber
          </Button>
        }
      />
    );
  }

  if (isDisabled) {
    return (
      <EmptyState
        icon={<HardDrives size={40} className="text-text-muted" weight="duotone" />}
        title="Sumber ini tidak ditampilkan"
        description="Pilih sumber yang mau tampil di Beranda, Jelajah, dan Populer."
        action={
          <Button onClick={() => router.push("/sources")} variant="outline" className="mt-4 rounded-xl shadow-sm font-bold">
            Atur sumber
          </Button>
        }
      />
    );
  }

  if (isLoading) {
    return (
      <div className="mt-4">
        <MangaGridSkeleton
          count={12}
          viewMode={viewMode === "compact" || viewMode === "list" ? "compact" : "grid"}
        />
      </div>
    );
  }

  if (isError && mangas.length === 0) {
    const alternatives = sourceOptions?.filter(({ value }) => value !== activeSourceId) ?? [];
    const changeSource = shouldChangeCatalogSource(error);
    return (
      <EmptyState
        icon={<SmileySad size={40} className="text-text-muted" weight="duotone" />}
        title="Katalog gagal dimuat"
        description={getCatalogErrorMessage(error)}
        action={
          changeSource ? (
            onSourceChange && alternatives.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="accent" className="mt-4 rounded-xl font-bold">Ganti sumber</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="center">
                  {alternatives.map(({ value, label }) => (
                    <DropdownMenuItem key={value} className="min-h-11" onSelect={() => onSourceChange(value)}>
                      {label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button onClick={() => router.push("/sources")} variant="accent" className="mt-4 rounded-xl font-bold">
                Atur sumber
              </Button>
            )
          ) : (
            <Button onClick={() => refetch()} variant="outline" className="mt-4 rounded-xl shadow-sm font-bold">
              Coba lagi
            </Button>
          )
        }
      />
    );
  }

  const renderPagination = () => (
    <div className="mt-12 py-4">
      <Pagination>
        <PaginationContent className="gap-1 sm:gap-2">
          <PaginationItem className="hidden sm:block">
            <PaginationPrevious10
              onClick={() => setPage(p => Math.max(1, p - 10))}
              className={cn(page <= 10 && "opacity-50 pointer-events-none")}
              aria-disabled={page <= 10}
            />
          </PaginationItem>
          <PaginationItem>
            <PaginationPrevious
              onClick={() => setPage(p => Math.max(1, p - 1))}
              className={cn(page === 1 && "opacity-50 pointer-events-none")}
              aria-disabled={page === 1}
            />
          </PaginationItem>

          {page > 2 && (
            <>
              <PaginationItem className="hidden md:block">
                <PaginationLink onClick={() => setPage(1)}>1</PaginationLink>
              </PaginationItem>
              <PaginationItem className="hidden sm:block">
                <PaginationEllipsis />
              </PaginationItem>
            </>
          )}

          {page > 1 && (
            <PaginationItem>
              <PaginationLink onClick={() => setPage(page - 1)}>{page - 1}</PaginationLink>
            </PaginationItem>
          )}

          <PaginationItem>
            <PaginationLink isActive>{page}</PaginationLink>
          </PaginationItem>

          {hasNextPage && (
            <PaginationItem>
              <PaginationLink onClick={() => setPage(page + 1)}>{page + 1}</PaginationLink>
            </PaginationItem>
          )}

          {hasNextPage && (
            <PaginationItem className="hidden sm:block">
              <PaginationEllipsis />
            </PaginationItem>
          )}

          <PaginationItem>
            <PaginationNext
              onClick={() => setPage(p => p + 1)}
              className={cn(!hasNextPage && "opacity-50 pointer-events-none")}
              aria-disabled={!hasNextPage}
            />
          </PaginationItem>
          <PaginationItem className="hidden sm:block">
            <PaginationNext10
              onClick={() => setPage(p => p + 10)}
              className={cn(!hasNextPage && "opacity-50 pointer-events-none")}
              aria-disabled={!hasNextPage}
            />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );

  if (mangas.length === 0) {
    const hasActiveFilters = Boolean(
      query ||
      selectedCollections.length > 0 ||
      selectedGenres.length > 0 ||
      excludedGenres.length > 0 ||
      selectedFormats.length > 0 ||
      selectedStatuses.length > 0 ||
      selectedReadingStatuses.length > 0
    );
    const hasPagination = page > 1 || Boolean(hasNextPage);

    if (hasActiveFilters) {
      if (hasNextPage) {
        return (
          <>
            <EmptyState
              icon={<MagnifyingGlass size={40} className="text-text-muted" weight="duotone" />}
              title="Belum ada kecocokan di halaman ini"
              description="Belum ada hasil di halaman ini. Masih ada halaman berikutnya."
              action={
                <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                  <Button onClick={() => setPage((p) => p + 1)} variant="primary" className="rounded-xl shadow-sm font-bold">
                    Halaman berikutnya
                  </Button>
                  <Button onClick={onResetFilters} variant="outline" className="rounded-xl shadow-sm font-bold">
                    Hapus filter
                  </Button>
                </div>
              }
            />
            {hasPagination && renderPagination()}
          </>
        );
      }

      if (page > 1) {
        return (
          <>
            <EmptyState
              icon={<MagnifyingGlass size={40} className="text-text-muted" weight="duotone" />}
              title="Belum ada kecocokan di halaman ini"
              description="Coba kembali ke halaman sebelumnya atau ubah filter aktif."
              action={
                <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                  <Button onClick={() => setPage((p) => Math.max(1, p - 1))} variant="primary" className="rounded-xl shadow-sm font-bold">
                    Halaman sebelumnya
                  </Button>
                  <Button onClick={onResetFilters} variant="outline" className="rounded-xl shadow-sm font-bold">
                    Hapus filter
                  </Button>
                </div>
              }
            />
            {renderPagination()}
          </>
        );
      }

      return (
        <EmptyState
          icon={<MagnifyingGlass size={40} className="text-text-muted" weight="duotone" />}
          title={partial ? "Belum ada hasil terverifikasi" : "Tidak ada yang cocok"}
          description={partial ? "Sebagian sumber belum dapat menerapkan filter ini." : "Coba kata kunci lain atau kurangi filter."}
          action={
            <Button onClick={onResetFilters} variant="outline" className="mt-4 rounded-xl shadow-sm font-bold">
              Hapus filter
            </Button>
          }
        />
      );
    }

    return (
      <>
        <EmptyState
          icon={<Books size={40} className="text-text-muted" weight="duotone" />}
          title={hasPagination ? "Belum ada komik di halaman ini" : "Belum ada komik dari sumber ini"}
          description={
            hasNextPage
              ? "Coba lanjut ke halaman berikutnya atau muat ulang katalog."
              : page > 1
                ? "Coba kembali ke halaman sebelumnya atau muat ulang katalog."
                : "Belum ada komik yang dapat dimuat dari sumber ini."
          }
          action={
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              {hasNextPage ? (
                <Button onClick={() => setPage((p) => p + 1)} variant="primary" className="rounded-xl shadow-sm font-bold">
                  Halaman berikutnya
                </Button>
              ) : page > 1 ? (
                <Button onClick={() => setPage((p) => Math.max(1, p - 1))} variant="primary" className="rounded-xl shadow-sm font-bold">
                  Halaman sebelumnya
                </Button>
              ) : null}
              <Button onClick={() => refetch()} variant="outline" className="rounded-xl shadow-sm font-bold">
                Coba lagi
              </Button>
            </div>
          }
        />
        {hasPagination && renderPagination()}
      </>
    );
  }

  return (
    <>
      {partial && <p role="status" className="mb-2 text-xs text-text-secondary">Hasil parsial: sebagian sumber belum dapat menerapkan filter ini.</p>}
      {isFetching && <p role="status" className="mb-2 text-xs text-text-secondary">Memperbarui katalog</p>}
      <LayoutGroup id="library-listing-cards">
        <motion.div
          layout={reducedMotion ? false : true}
          transition={reducedMotion ? { duration: 0 } : transitions.layout}
          className={cn(
            viewMode === "compact" || viewMode === "list" ? MANGA_COMPACT_GRID_CLASS : MANGA_GRID_CLASS,
            "motion-reduce:transition-none"
          )}
        >
          {mangas.map((manga, index) => {
            const sourceId = activeSourceId === "all" ? manga.sourceId : activeSourceId;
            if (!sourceId) return null;
            const itemKey = `${sourceId}::${manga.id}`;
            const isSelected = selectedItems?.has(itemKey);

            return (
              <div key={JSON.stringify([sourceId, manga.id])} className="relative group w-full h-full flex flex-col">
                <div inert={isSelectionMode ? true : undefined} className="h-full flex flex-col">
                  {viewMode === "grid" ? (
                    <ShelfCard
                      manga={manga}
                      sourceId={sourceId}
                      showSourceBadge={true}
                      index={index}
                      animateReveal={true}
                    />
                  ) : (
                    <CompactCard
                      manga={manga}
                      sourceId={sourceId}
                      showSourceBadge={true}
                      index={index}
                      animateReveal={true}
                    />
                  )}
                </div>
                {isSelectionMode && onToggleSelectItem && (
                  <button
                    type="button"
                    onClick={() => onToggleSelectItem(itemKey)}
                    className={cn(
                      "absolute inset-0 z-20 rounded-xl flex items-start justify-end p-2.5 motion-safe:transition-all motion-safe:duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      isSelected
                        ? "bg-accent/15 border-2 border-accent"
                        : "bg-surface-overlay/75 hover:bg-surface-overlay/90 border border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    )}
                    aria-label={`${isSelected ? "Batal pilih" : "Pilih"} ${manga.title}`}
                    aria-pressed={Boolean(isSelected)}
                  >
                      <div
                      className={cn(
                        "w-6 h-6 rounded-lg flex items-center justify-center motion-safe:transition-transform motion-safe:duration-200",
                        isSelected
                          ? "bg-accent text-accent-on scale-110"
                          : "bg-surface-raised border border-border-strong"
                      )}
                    >
                      {isSelected && <Check size={16} weight="regular" aria-hidden="true" />}
                    </div>
                  </button>
                )}
              </div>
            );
          })}
        </motion.div>
      </LayoutGroup>

      {renderPagination()}
    </>
  );
}
