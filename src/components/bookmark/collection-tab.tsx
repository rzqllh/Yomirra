"use client";

import * as React from "react";
import Link from "next/link";
import { BookBookmark, Compass, MagnifyingGlass, PencilSimple, Trash, Folder, Plus } from "@phosphor-icons/react";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import { MangaGrid } from "@/components/komik/manga-grid";
import { ShelfCard } from "@/components/komik/card";
import { FilterChip } from "@/components/ui/filter-chip";
import { CollectionToolbar } from "./collection-toolbar";
import { CollectionSelectionToolbar } from "./collection-selection-toolbar";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { CreateCollectionModal, RenameCollectionModal } from "@/components/collection/collection-modals";
import { getLibraryHref, getSearchHref, getCanonicalSavedDetailHref, getMangaDetailHref } from "@/shared/lib/routes";
import { DuplicateReviewBanner } from "./duplicate-review-banner";
import { WorkIdentitySheets, type ManagedWorkTarget, type MergeSourceTarget } from "./work-identity-controls";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import type { VerifiedCatalogGroup, CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import type { LibraryItem } from "@/shared/store/library-store";
import type { LibrarySort } from "@/shared/lib/library/sorting";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import { useCollectionStore } from "@/shared/store/collection-store";
import { libraryMembershipKeys } from "@/shared/lib/library-identity";
import { FolderOrderControls, moveFolder } from "./folder-order-controls";
import type { useLibraryIdentityActions } from "@/shared/hooks/use-library-identity-actions";
import { toast } from "sonner";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  PaginationEllipsis,
} from "@/components/ui/pagination";
import { PageToolbar } from "@/components/ui/layout";
import { cn } from "@/shared/utils/cn";
import type { Collection } from "@/shared/types/collection";
import type { MangaUpdateItem } from "@/shared/types/update";
import { getUpdateKey, useUpdateStore } from "@/shared/store/update-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { unreadCount } from "@/shared/lib/unread-chapters";
import type {
  SmartCollection,
  SmartCollectionId,
} from "@/shared/lib/smart-collections";

export interface CollectionTabProps {
  searchQuery: string;
  onSearchChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSearchClear: () => void;
  sortBy: LibrarySort;
  onSortChange: (v: LibrarySort) => void;
  sourceFilter?: string | null;
  onSourceFilterChange?: (v: string | null) => void;
  availableSources?: { id: string; name: string }[];
  isSelectionMode: boolean;
  onToggleSelectionMode: () => void;
  selectedItems: Set<string>;
  onToggleSelectItem: (key: string) => void;
  onSelectAll: () => void;
  isDeleteDialogOpen: boolean;
  onOpenDeleteDialogChange: (open: boolean) => void;
  onConfirmBulkDelete: () => void;
  totalItemsCount: number;
  scopedItems?: Array<Pick<LibraryItem, "sourceId" | "mangaId" | "id">>;
  filteredCount: number;
  paginatedCollection: Array<Partial<LibraryItem> & Pick<LibraryItem, "sourceId" | "mangaId" | "title"> & { sourceBindings?: SourceBinding[] }>;
  collectionPage: number;
  setCollectionPage: React.Dispatch<React.SetStateAction<number>>;
  totalPages: number;
  // Custom collection props
  collections?: Collection[];
  membershipsByManga?: Record<string, string[]>;
  selectedCollectionId?: string | null;
  onSelectCollectionId?: (id: string | null) => void;
  smartCollections?: SmartCollection[];
  selectedSmartCollectionId?: SmartCollectionId | null;
  onSelectSmartCollectionId?: (id: SmartCollectionId | null) => void;
  onClearCollectionFilters?: () => void;
  onCreateCollection?: (name: string) => void;
  onRenameCollection?: (id: string, name: string) => void;
  onDeleteCollection?: (id: string) => void;
  visibleCatalogGroups?: VerifiedCatalogGroup<LibraryItem>[];
  identityActions?: ReturnType<typeof useLibraryIdentityActions>;
}

export function CollectionTab({
  searchQuery,
  onSearchChange,
  onSearchClear,
  sortBy,
  onSortChange,
  sourceFilter,
  onSourceFilterChange,
  availableSources,
  isSelectionMode,
  onToggleSelectionMode,
  selectedItems,
  onToggleSelectItem,
  onSelectAll,
  isDeleteDialogOpen,
  onOpenDeleteDialogChange,
  onConfirmBulkDelete,
  totalItemsCount,
  scopedItems = [],
  filteredCount,
  paginatedCollection,
  collectionPage,
  setCollectionPage,
  totalPages,
  collections = [],
  membershipsByManga = {},
  selectedCollectionId = null,
  onSelectCollectionId,
  smartCollections = [],
  selectedSmartCollectionId = null,
  onSelectSmartCollectionId,
  onClearCollectionFilters,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  visibleCatalogGroups,
  identityActions,
}: CollectionTabProps) {
  const chapterUpdates = useUpdateStore((state) => state.items);
  const history = useHistoryStore((state) => state.items);
  const readingStatuses = useCollectionStore((state) => state.readingStatusByManga);
  const dragFolder = React.useRef<string | null>(null);
  const [managingWork, setManagingWork] = React.useState<ManagedWorkTarget | null>(null);
  const [mergingWork, setMergingWork] = React.useState<MergeSourceTarget | null>(null);
  // Dialog states for collection management
  const [isCreateOpen, setIsCreateOpen] = React.useState(false);
  const [isRenameOpen, setIsRenameOpen] = React.useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [activeCollectionId, setActiveCollectionId] = React.useState<string | null>(null);

  const handleCreate = (name: string) => {
    try {
      onCreateCollection?.(name);
      toast.success("Koleksi dibuat", {
        description: `Koleksi "${name}" siap digunakan.`,
      });
    } catch (err) {
      toast.error("Koleksi gagal dibuat", {
        description: err instanceof Error ? err.message : "Periksa kembali nama koleksi dan coba lagi.",
      });
    }
  };

  const handleRename = (name: string) => {
    if (!activeCollectionId) return;
    try {
      onRenameCollection?.(activeCollectionId, name);
      toast.success("Nama koleksi diperbarui", {
        description: `Koleksi diubah menjadi "${name}".`,
      });
      setActiveCollectionId(null);
    } catch (err) {
      toast.error("Nama koleksi gagal diperbarui", {
        description: err instanceof Error ? err.message : "Periksa kembali nama koleksi dan coba lagi.",
      });
    }
  };

  const handleDelete = () => {
    if (!activeCollectionId) return;
    onDeleteCollection?.(activeCollectionId);
    if (selectedCollectionId === activeCollectionId) {
      onSelectCollectionId?.(null);
    }
    toast.info("Koleksi dihapus", {
      description: "Komik di dalamnya tetap tersimpan di Library.",
    });
    setIsDeleteOpen(false);
    setActiveCollectionId(null);
  };

  const uniqueTitlesCount = React.useMemo(() => {
    const list = scopedItems ?? [];
    // Already deduplicated by verified identity, not by possibly colliding titles.
    return list.length;
  }, [scopedItems]);

  const getMangaCount = (collectionId: string) => {
    if (scopedItems && scopedItems.length > 0) {
      const matching = scopedItems.filter((item) => {
        const key = item.id ?? `${item.sourceId}::${item.mangaId}`;
        const legacyKey = `${item.sourceId}::${item.mangaId}`;
        const memberships = membershipsByManga[key] || membershipsByManga[legacyKey] || [];
        return memberships.includes(collectionId);
      });
      return matching.length;
    }
    return Object.values(membershipsByManga).filter((ids) => ids.includes(collectionId)).length;
  };

  const visibleSmartCollections = smartCollections.filter(
    (collection) =>
      collection.items.length > 0 || collection.id === selectedSmartCollectionId
  );

  const hasCollectionFilter = Boolean(selectedCollectionId) || Boolean(selectedSmartCollectionId);

  const clearCollectionFilters = () => {
    if (onClearCollectionFilters) {
      onClearCollectionFilters();
      return;
    }
    onSelectCollectionId?.(null);
    onSelectSmartCollectionId?.(null);
  };

  return (
    <div
      role="tabpanel"
      id="tabpanel-collection"
      aria-labelledby="tab-collection"
      className="space-y-4"
    >
      <PageToolbar>
        <CollectionToolbar
          searchQuery={searchQuery}
          onSearchChange={onSearchChange}
          onSearchClear={onSearchClear}
          sortBy={sortBy}
          onSortChange={onSortChange}
          sourceFilter={sourceFilter}
          onSourceFilterChange={onSourceFilterChange}
          availableSources={availableSources}
          isSelectionMode={isSelectionMode}
          onToggleSelectionMode={onToggleSelectionMode}
          totalCount={totalItemsCount}
          onCreateCollectionClick={() => {
            setNewName("");
            setIsCreateOpen(true);
          }}
        />

        <div className="space-y-3">
          {/* Row 1: System Reading Status (Smart Collections) */}
          <div>
            <div className="mb-2 flex items-center gap-2 px-0.5">
              <span className="text-xs font-semibold text-text-muted">
                Otomatis
              </span>
              <span className="text-xs text-text-muted">
                Dari aktivitas bacamu
              </span>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto [scrollbar-width:thin] overscroll-x-contain touch-pan-x py-1 px-0.5">
              <FilterChip
                label={
                  <span className="flex items-center gap-1.5">
                    <span>Semua</span>
                    <span className="text-2xs opacity-70">{uniqueTitlesCount || totalItemsCount}</span>
                  </span>
                }
                aria-label={`Semua bookmark, ${uniqueTitlesCount || totalItemsCount} judul`}
                selected={!selectedSmartCollectionId}
                variant={!selectedSmartCollectionId ? "accent-solid" : "default"}
                onClick={() => onSelectSmartCollectionId?.(null)}
                className="shrink-0"
              />

              {visibleSmartCollections.map((collection) => {
                const isSelected = selectedSmartCollectionId === collection.id;
                const count = collection.items.length;
                return (
                  <FilterChip
                    key={collection.id}
                    label={
                      <span className="flex items-center gap-1.5">
                        <span>{collection.label}</span>
                        <span className={cn("text-2xs", count === 0 ? "opacity-40" : "opacity-70")}>
                          {count}
                        </span>
                      </span>
                    }
                    aria-label={`${collection.label}, ${count} judul`}
                    selected={isSelected}
                    variant={isSelected ? "accent-solid" : "default"}
                    onClick={() =>
                      onSelectSmartCollectionId?.(
                        isSelected ? null : collection.id
                      )
                    }
                    className="shrink-0"
                  />
                );
              })}
            </div>
          </div>

          {/* Row 2: User Custom Collections */}
          <div>
            <div className="mb-2 flex items-center gap-2 px-0.5">
              <span className="text-xs font-semibold text-text-muted">
                Koleksi Kamu
              </span>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto [scrollbar-width:thin] overscroll-x-contain touch-pan-x py-1 px-0.5">
              <FilterChip
                label={
                  <span className="flex items-center gap-1.5">
                    <span>Semua Koleksi</span>
                  </span>
                }
                aria-label="Semua koleksi kamu"
                selected={!selectedCollectionId}
                variant={!selectedCollectionId ? "accent-solid" : "default"}
                onClick={() => onSelectCollectionId?.(null)}
                className="shrink-0"
              />

              {collections.map((collection) => {
                const isSelected = selectedCollectionId === collection.id;
                const count = getMangaCount(collection.id);

                return (
                  <div
                    key={collection.id}
                    className="relative flex items-center shrink-0 group"
                    draggable
                    onDragStart={(event) => {
                      dragFolder.current = collection.id;
                      event.dataTransfer.setData("text/plain", collection.id);
                    }}
                    onDragEnd={() => { dragFolder.current = null; }}
                    onDragOver={(event) => { if (dragFolder.current) event.preventDefault(); }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragFolder.current) moveFolder(collections, dragFolder.current, collection.id);
                      dragFolder.current = null;
                    }}
                  >
                    <FilterChip
                      label={
                        <span className="flex items-center gap-1.5">
                          <Folder size={14} weight={collection.pinned ? "fill" : "regular"} />
                          <span>{collection.name}</span>
                          <span className={cn("text-xs", count === 0 ? "opacity-40" : "opacity-70")}>
                            {count}
                          </span>
                        </span>
                      }
                      aria-label={`${collection.name}, ${count} judul`}
                      selected={isSelected}
                      variant={isSelected ? "accent-solid" : "default"}
                      onClick={() =>
                        onSelectCollectionId?.(
                          isSelected ? null : collection.id
                        )
                      }
                      className="shrink-0"
                    />

                    {isSelected && (
                      <div className="flex items-center ml-1 gap-1">
                        <FolderOrderControls folders={collections} folder={collection} />
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setActiveCollectionId(collection.id);
                            setNewName(collection.name);
                            setIsRenameOpen(true);
                          }}
                          className="size-11 rounded-lg bg-surface-raised border border-border-subtle hover:text-text-primary text-text-muted flex items-center justify-center transition-colors"
                          aria-label={`Ubah nama ${collection.name}`}
                        >
                          <PencilSimple size={15} weight="regular" />
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setActiveCollectionId(collection.id);
                            setIsDeleteOpen(true);
                          }}
                          className="size-11 rounded-lg bg-surface-raised border border-border-subtle hover:text-semantic-error text-text-muted flex items-center justify-center transition-colors"
                          aria-label={`Hapus ${collection.name}`}
                        >
                          <Trash size={15} weight="regular" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setNewName("");
                  setIsCreateOpen(true);
                }}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-dashed border-border-default px-3.5 py-1 text-xs font-semibold text-text-secondary hover:border-accent hover:text-accent transition-colors shrink-0"
              >
                <Plus size={14} weight="bold" />
                <span>Buat Koleksi</span>
              </button>
            </div>
          </div>
        </div>
      </PageToolbar>

      {isSelectionMode && (
        <CollectionSelectionToolbar
          folders={collections}
          groups={(visibleCatalogGroups ?? []).filter(({ representative }) =>
            selectedItems.has(`${representative.sourceId}::${representative.mangaId}`))}
          selectedCount={selectedItems.size}
          totalCount={filteredCount}
          onSelectAll={onSelectAll}
          onCancelSelection={onToggleSelectionMode}
          isDeleteDialogOpen={isDeleteDialogOpen}
          onOpenDeleteDialogChange={onOpenDeleteDialogChange}
          onConfirmBulkDelete={onConfirmBulkDelete}
        />
      )}

      {identityActions && identityActions.duplicateSuggestions.length > 0 && (
        <DuplicateReviewBanner
          suggestions={identityActions.duplicateSuggestions}
          onMerge={(s, primary) => void identityActions.handleMergeSuggestion(s, primary)}
          onMarkNotSame={(s) => void identityActions.handleRejectSuggestion(s)}
        />
      )}

      {totalItemsCount === 0 ? (
        <EmptyState
          icon={<BookBookmark size={32} weight="bold" />}
          title="Belum ada bookmark"
          description="Komik yang kamu simpan akan muncul di sini."
          action={
            <Button asChild variant="primary">
              <Link href={getLibraryHref()}>
                <Compass size={20} weight="regular" className="mr-1.5" />
                Jelajahi Katalog
              </Link>
            </Button>
          }
        />
      ) : filteredCount === 0 ? (
        <EmptyState
          icon={<MagnifyingGlass size={32} weight="bold" />}
          title="Bookmark tidak ditemukan"
          description={
            hasCollectionFilter
              ? "Belum ada bookmark yang masuk kategori ini."
              : `Tidak ada bookmark yang cocok dengan kata kunci "${searchQuery}".`
          }
          action={
            hasCollectionFilter ? (
              <Button
                variant="primary"
                onClick={clearCollectionFilters}
              >
                Tampilkan semua bookmark
              </Button>
            ) : (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  variant="secondary"
                  onClick={onSearchClear}
                >
                  Hapus pencarian
                </Button>
                <Button asChild variant="primary" className="h-auto whitespace-normal">
                  <Link href={getSearchHref(searchQuery)}>
                    <MagnifyingGlass size={18} weight="bold" className="mr-1.5" />
                    Cari di seluruh katalog
                  </Link>
                </Button>
              </div>
            )
          }
        />
      ) : (
        <>
          <MangaGrid>
            {paginatedCollection.map((manga) => {
              const itemKey = `${manga.sourceId}::${manga.mangaId}`;
              const isSelected = selectedItems.has(itemKey);
              const savedUpdate = manga.id ? chapterUpdates[manga.id] : undefined;
              const legacyUpdate = chapterUpdates[getUpdateKey(manga.sourceId, manga.mangaId)];
              const savedChapterUpdates = [savedUpdate, legacyUpdate].filter((update): update is MangaUpdateItem =>
                update !== undefined && Boolean(update.latestChapterId) &&
                update.sourceId === manga.sourceId &&
                update.mangaId === manga.mangaId
              );

              const group = visibleCatalogGroups?.find(
                (g) => g.representative.sourceId === manga.sourceId && g.representative.mangaId === manga.mangaId
              );
              const savedKeys = group?.members.flatMap(libraryMembershipKeys) ?? [manga.id ?? itemKey, itemKey];
              const allBindings: readonly CanonicalSourceIdentity[] =
                group?.sourceBindings ??
                (manga.sourceBindings?.length
                  ? manga.sourceBindings
                  : [{ sourceId: manga.sourceId, mangaId: manga.mangaId }]);

              const workIdentityActions = identityActions
                ? {
                    sourceBindingsCount: allBindings.length,
                    canUndoMerge: identityActions.canUndoMerge,
                    onOpenManageSources: () =>
                      setManagingWork({
                        title: manga.title,
                        sourceBindings: allBindings,
                        canonicalWorkId: manga.canonicalWorkId,
                        sources: allBindings.map((ref) => ({
                          sourceId: ref.sourceId,
                          mangaId: ref.mangaId,
                          sourceName: getSourceDisplayName(ref.sourceId) || ref.sourceId,
                          href: getMangaDetailHref(ref.sourceId, ref.mangaId, "/bookmark?tab=collection"),
                          isPrimary:
                            ref.sourceId === (group?.preferredPrimary?.sourceId ?? manga.sourceId) &&
                            ref.mangaId === (group?.preferredPrimary?.mangaId ?? manga.mangaId),
                        })),
                      }),
                    onMakeCurrentPrimary:
                      allBindings.length > 1
                        ? () =>
                            void identityActions.handleSetPrimary(allBindings, {
                              sourceId: manga.sourceId,
                              mangaId: manga.mangaId,
                            })
                        : undefined,
                    onOpenMergePicker: () =>
                      setMergingWork({
                        title: manga.title,
                        sourceBindings: allBindings,
                        preferredPrimary: { sourceId: manga.sourceId, mangaId: manga.mangaId },
                        canonicalWorkId: manga.canonicalWorkId,
                      }),
                    onSplitCurrentSource:
                      allBindings.length > 1
                        ? () =>
                            void identityActions.handleSplitSource(allBindings, {
                              sourceId: manga.sourceId,
                              mangaId: manga.mangaId,
                            })
                        : undefined,
                    onUndoMerge: identityActions.canUndoMerge ? () => void identityActions.handleUndo() : undefined,
                  }
                : undefined;

              return (
                <div key={itemKey} className="relative group h-full flex flex-col">
                  <div inert={isSelectionMode ? true : undefined} className="h-full flex flex-col">
                    <ShelfCard
                      savedReadingStatus={savedKeys.map((key) => readingStatuses[key]).find(Boolean)}
                      savedUnread={Math.max(0, ...savedKeys.map((key) => {
                        const row = chapterUpdates[key];
                        return unreadCount(row, history, allBindings) ?? Number(Boolean(row?.latestChapterId && !row.seenAt));
                      }))}
                      manga={{
                        id: manga.mangaId,
                        title: manga.title,
                        coverUrl: manga.coverUrl ?? "",
                        status: manga.status,
                        format: manga.format,
                        isNsfw: manga.isNsfw,
                        author: manga.author,
                        score: manga.userRating,
                      }}
                      sourceId={manga.sourceId}
                      sourceBindings={manga.sourceBindings}
                      canonicalDetailHref={getCanonicalSavedDetailHref(manga.id ?? `${manga.sourceId}::${manga.mangaId}`)}
                      showBookmarkAction={!isSelectionMode}
                      showSourceBadge={true}
                      savedLibraryCard
                      savedChapterUpdates={savedChapterUpdates}
                      workIdentityActions={workIdentityActions}
                    />
                  </div>

                  {isSelectionMode && (
                    <label
                      className={cn(
                        "absolute inset-0 z-20 rounded-xl flex cursor-pointer items-start justify-end p-2.5 motion-safe:transition-all motion-safe:duration-200 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent",
                        isSelected
                          ? "bg-accent/20 border-2 border-accent"
                          : "bg-scrim/40 hover:bg-scrim/50 border border-border-glass"
                      )}
                    >
                      <input type="checkbox" aria-label={`Pilih ${manga.title}`} checked={isSelected}
                        onChange={() => onToggleSelectItem(itemKey)} className="size-6 accent-accent" />
                    </label>
                  )}
                </div>
              );
            })}
          </MangaGrid>

          {totalPages > 1 && (
            <div className="mt-8 py-4">
              <Pagination>
                <PaginationContent className="gap-1 sm:gap-2">
                  <PaginationItem>
                    <PaginationPrevious
                      onClick={() => setCollectionPage((p) => Math.max(1, p - 1))}
                      disabled={collectionPage === 1}
                    />
                  </PaginationItem>

                  {Array.from({ length: totalPages }).map((_, i) => {
                    const p = i + 1;
                    if (
                      p === 1 ||
                      p === totalPages ||
                      (p >= collectionPage - 1 && p <= collectionPage + 1)
                    ) {
                      return (
                        <PaginationItem key={p}>
                          <PaginationLink
                            isActive={p === collectionPage}
                            onClick={() => setCollectionPage(p)}
                          >
                            {p}
                          </PaginationLink>
                        </PaginationItem>
                      );
                    }
                    if (p === collectionPage - 2 || p === collectionPage + 2) {
                      return (
                        <PaginationItem key={p} className="hidden sm:block">
                          <PaginationEllipsis />
                        </PaginationItem>
                      );
                    }
                    return null;
                  })}

                  <PaginationItem>
                    <PaginationNext
                      onClick={() => setCollectionPage((p) => Math.min(totalPages, p + 1))}
                      disabled={collectionPage === totalPages}
                    />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          )}
        </>
      )}

      {/* Create Modal */}
      <CreateCollectionModal
        isOpen={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        onSubmit={handleCreate}
      />

      {/* Rename Modal */}
      <RenameCollectionModal
        isOpen={isRenameOpen}
        onOpenChange={setIsRenameOpen}
        initialName={newName}
        onSubmit={handleRename}
      />

      {/* Delete Modal */}
      <ConfirmationModal
        isOpen={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        title="Hapus koleksi?"
        description="Folder koleksi ini akan dihapus. Komik di dalamnya tidak akan terhapus dari Library."
        confirmLabel="Hapus"
        cancelLabel="Batal"
        variant="danger"
        onConfirm={handleDelete}
      />

      {identityActions && (
        <WorkIdentitySheets
          managingWork={managingWork}
          onCloseManage={() => setManagingWork(null)}
          mergingWork={mergingWork}
          onCloseMerge={() => setMergingWork(null)}
          actions={identityActions}
        />
      )}
    </div>
  );
}
