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
import { ReadingTab } from "./reading-tab";
import { CollectionTab } from "./collection-tab";
import { DestinationHeader } from "@/components/chrome/header";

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
  const identityActions = useLibraryIdentityActions();
  const libraryItemCount = collection.visibleCatalogCount;
  const rawUnread = useUpdateStore((state) => state.getUnreadCount());
  const unreadCount = typeof rawUnread === "function" ? (rawUnread as () => number)() : (Number(rawUnread) || 0);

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

        {/* Unified Navigation & Utility Row */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 w-full">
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
            className="w-full sm:w-auto"
            layoutId="bookmark-tab-pill"
          />

          <Link
            href="/updates"
            className="inline-flex min-h-11 items-center justify-between sm:justify-start gap-2 px-3.5 py-2 rounded-xl bg-surface-raised border border-border-subtle hover:bg-surface-hover hover:border-border-default text-xs font-semibold text-text-secondary transition-colors shrink-0"
          >
            <span className="flex items-center gap-2">
              <CalendarBlank size={16} weight="regular" className="text-text-muted" />
              <span>Jadwal rilis mingguan</span>
            </span>
            {unreadCount > 0 && (
              <span className="text-2xs px-1.5 py-0.5 rounded-md bg-status-error-bg text-status-error-fg font-bold">
                {unreadCount > 99 ? "99+" : unreadCount} baru
              </span>
            )}
          </Link>
        </div>

        <div>
          {activeTab === "reading" && (
            <ReadingTab
              groupedHistory={reading.groupedHistory}
              pendingDeletions={reading.pendingDeletions}
              onRemoveHistory={reading.handleRemoveHistory}
              identityActions={identityActions}
            />
          )}

          {activeTab === "collection" && (
            <CollectionTab
              searchQuery={collection.searchQuery}
              onSearchChange={(e) => collection.setSearchQuery(e.target.value)}
              onSearchClear={() => collection.setSearchQuery("")}
              sortBy={collection.sortBy}
              onSortChange={collection.setSortBy}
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
              onCreateCollection={collection.createCollection}
              onRenameCollection={collection.renameCollection}
              onDeleteCollection={collection.deleteCollection}
              visibleCatalogGroups={collection.visibleCatalogGroups}
              identityActions={identityActions}
            />
          )}
        </div>
      </PageContainer>
    </Surface>
  );
}
