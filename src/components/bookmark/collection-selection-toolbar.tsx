"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Trash } from "@phosphor-icons/react";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";

export interface CollectionSelectionToolbarProps {
  selectedCount: number;
  totalCount: number;
  onSelectAll: () => void;
  onCancelSelection: () => void;
  isDeleteDialogOpen: boolean;
  onOpenDeleteDialogChange: (open: boolean) => void;
  onConfirmBulkDelete: () => void;
}

export function CollectionSelectionToolbar({
  selectedCount,
  totalCount,
  onSelectAll,
  onCancelSelection,
  isDeleteDialogOpen,
  onOpenDeleteDialogChange,
  onConfirmBulkDelete,
}: CollectionSelectionToolbarProps) {
  const isAllSelected = selectedCount === totalCount && totalCount > 0;

  return (
    <>
      <div className="koma-panel mb-4 flex items-center justify-between gap-3 p-3 animate-in fade-in slide-in-from-top-2 duration-200">
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onSelectAll}
            className="text-xs font-bold"
          >
            {isAllSelected ? "Batal Semua" : "Pilih Semua"}
          </Button>
          <span className="font-mono text-xs font-bold text-text-muted">
            {selectedCount} terpilih
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={onCancelSelection}
            className="text-xs font-bold"
          >
            Selesai
          </Button>
          {selectedCount > 0 && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => onOpenDeleteDialogChange(true)}
              className="gap-1.5 text-xs font-extrabold"
            >
              <Trash size={14} weight="bold" aria-hidden="true" />
              Hapus ({selectedCount})
            </Button>
          )}
        </div>
      </div>

      <ConfirmationModal
        isOpen={isDeleteDialogOpen}
        onOpenChange={onOpenDeleteDialogChange}
        title="Hapus Bookmark?"
        description={`${selectedCount} komik akan dihapus dari bookmark. Kamu bisa menambahkannya lagi kapan saja dari halaman Pencarian.`}
        confirmLabel="Hapus"
        cancelLabel="Batal"
        variant="danger"
        onConfirm={onConfirmBulkDelete}
      />
    </>
  );
}
