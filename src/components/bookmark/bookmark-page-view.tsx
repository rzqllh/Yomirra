"use client";

import * as React from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { CalendarBlank } from "@phosphor-icons/react";
import { PageContainer } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { BookmarkSkeleton } from "@/components/skeletons/bookmark-skeleton";
import { useBookmarkReading } from "@/shared/hooks/use-bookmark-reading";
import { useBookmarkCollection } from "@/shared/hooks/use-bookmark-collection";
import { useLibraryIdentityActions } from "@/shared/hooks/use-library-identity-actions";
import { useUpdateStore } from "@/shared/store/update-store";
import { useUpdateGroups } from "@/shared/hooks/use-update-groups";
import { useUpdateVisibility } from "@/shared/hooks/use-update-visibility";
import { ReadingTab } from "./reading-tab";
import { ReadingCleanup } from "./reading-cleanup";
import { CollectionTab } from "./collection-tab";
import { LibraryHygiene } from "./library-hygiene";
import { DestinationHeader } from "@/components/chrome/header";
import { useFolderSuggestions } from "@/components/collection/folder-suggestions";

export type BookmarkTab = "reading" | "collection";

export function BookmarkPageView() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialTabParam = searchParams.get("tab") as BookmarkTab | null;

  const validTabs: BookmarkTab[] = ["reading", "collection"];
  const [activeTab, setActiveTab] = React.useState<BookmarkTab>(
    initialTabParam && validTabs.includes(initialTabParam) ? initialTabParam : "reading"
  );

  const reading = useBookmarkReading();
  const collection = useBookmarkCollection();
  const folders = useFolderSuggestions();
  const identityActions = useLibraryIdentityActions();
  const libraryItemCount = collection.visibleCatalogCount;
  const groups = useUpdateGroups();
  const isVisible = useUpdateVisibility();
  const unreadCount = useUpdateStore((state) => state.getUnreadCount(isVisible, groups.key));

  const handleTabChange = (tab: BookmarkTab) => {
    setActiveTab(tab);
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "reading") {
      params.delete("tab");
    } else {
      params.set("tab", tab);
    }
    const query = params.toString();
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
  };

  if (!reading.isMounted || !collection.isMounted) {
    return (
      <Surface variant="base" className="w-full">
        <PageContainer hasMobileHeader>
          <BookmarkSkeleton />
        </PageContainer>
      </Surface>
    );
  }

  return (
    <Surface variant="base" className="w-full">
      <PageContainer hasMobileHeader>
        <DestinationHeader destination="bookmark" />

        {/* Tabs + compact schedule utility share one row on every tab. */}
        <div className="flex items-center gap-2 w-full">
          <SegmentedControl
            options={[
              { value: "reading", label: "Sedang dibaca" },
              {
                value: "collection",
                label: `Tersimpan${libraryItemCount > 0 ? ` (${libraryItemCount})` : ""}`,
              },
            ]}
            value={activeTab}
            onChange={(val) => handleTabChange(val as BookmarkTab)}
            variant="quick-rail"
            scrollable
            ariaLabel="Tampilan Library"
            className="min-w-0 flex-1 sm:flex-none"
            layoutId="bookmark-tab-pill"
          />

          <Link
            href="/updates"
            className="ink-btn ink-btn-secondary relative ml-auto size-11 shrink-0 gap-1.5 p-0 text-xs sm:size-auto sm:min-h-11 sm:px-3"
          >
            <CalendarBlank size={18} weight="regular" className="text-text-muted" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Jadwal rilis mingguan</span>
            {unreadCount > 0 && (
              <span className="absolute -right-1.5 -top-1.5 rounded-md bg-status-error-bg px-1.5 py-0.5 text-2xs font-bold text-status-error-fg sm:static">
                <span aria-hidden="true" className="sm:hidden">{unreadCount > 99 ? "99+" : unreadCount}</span>
                <span className="sr-only sm:not-sr-only">{unreadCount > 99 ? "99+" : unreadCount} baru</span>
              </span>
            )}
          </Link>
        </div>

        <div>
          {activeTab === "reading" && (
            <details><summary className="min-h-11 cursor-pointer py-3 text-sm">Kelola riwayat</summary><ReadingCleanup groups={collection.visibleCatalogGroups} history={reading.groupedHistory} /></details>
          )}
          {activeTab === "reading" && (
            <ReadingTab
              groupedHistory={reading.groupedHistory}
              pendingDeletions={reading.pendingDeletions}
              onRemoveHistory={reading.handleRemoveHistory}
              identityActions={identityActions}
            />
          )}

          {activeTab === "collection" && libraryItemCount > 0 && !collection.isSelectionMode && <details><summary className="min-h-11 cursor-pointer py-3 text-sm">Periksa koleksi</summary><LibraryHygiene /></details>}
          {activeTab === "collection" && (
            <CollectionTab
              searchQuery={collection.searchQuery}
              onSearchChange={(e) => collection.setSearchQuery(e.target.value)}
              onSearchClear={() => collection.setSearchQuery("")}
              sortBy={collection.sortBy}
              onSortChange={collection.setSortBy}
              filters={collection.statusFilters}
              onFiltersChange={collection.setStatusFilters}
              sourceFilter={collection.sourceFilter}
              onSourceFilterChange={collection.setSourceFilter}
              availableSources={collection.availableSources}
              isSelectionMode={collection.isSelectionMode}
              onToggleSelectionMode={() => {
                collection.setIsSelectionMode(!collection.isSelectionMode);
                collection.setSelectedItems(new Set());
              }}
              selectedItems={collection.selectedItems}
              onToggleSelectItem={collection.toggleSelectItem}
              onSelectAll={collection.handleSelectAll}
              isDeleteDialogOpen={collection.isDeleteDialogOpen}
              onOpenDeleteDialogChange={collection.setIsDeleteDialogOpen}
              onConfirmBulkDelete={collection.handleConfirmBulkDelete}
              totalItemsCount={collection.totalLibraryItemsCount}
              scopedItems={collection.scopedItems}
              filteredCount={collection.filteredAndSortedLibraryItems.length}
              paginatedCollection={collection.paginatedCollection}
              collectionPage={collection.collectionPage}
              setCollectionPage={collection.setCollectionPage}
              totalPages={collection.totalPages}
              collections={collection.collections}
              membershipsByManga={collection.membershipsByManga}
              selectedCollectionId={collection.selectedCollectionId}
              onSelectCollectionId={collection.setSelectedCollectionId}
              smartCollections={collection.smartCollections}
              selectedSmartCollectionId={collection.selectedSmartCollectionId}
              onSelectSmartCollectionId={collection.setSelectedSmartCollectionId}
              onClearCollectionFilters={collection.clearCollectionFilters}
              onCreateCollection={(name) => { void folders.suggest(collection.createCollection(name)); }}
              onRenameCollection={collection.renameCollection}
              onDeleteCollection={collection.deleteCollection}
              visibleCatalogGroups={collection.visibleCatalogGroups}
              identityActions={identityActions}
            />
          )}
        </div>
        {folders.dialog}
      </PageContainer>
    </Surface>
  );
}
