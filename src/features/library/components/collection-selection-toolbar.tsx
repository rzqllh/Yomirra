"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Trash } from "@phosphor-icons/react";
import { ConfirmationModal } from "@/components/ui/confirmation-modal";
import { toast } from "@/shared/lib/notify";
import { applyBulk, type BulkAction } from "@/shared/lib/library/bulk";
import type { SavedGroup } from "@/shared/lib/library/sorting";
import type { Collection, ReadingStatus } from "@/shared/types/collection";

const statuses: [ReadingStatus, string][] = [
  ["reading", "Sedang dibaca"], ["completed", "Selesai"], ["on-hold", "Ditunda"],
  ["dropped", "Dihentikan"], ["plan-to-read", "Rencana baca"],
];

export interface CollectionSelectionToolbarProps {
  folders: Collection[];
  groups: SavedGroup[];
  selectedCount: number;
  totalCount: number;
  onSelectAll: () => void;
  onCancelSelection: () => void;
  isDeleteDialogOpen: boolean;
  onOpenDeleteDialogChange: (open: boolean) => void;
  onConfirmBulkDelete: () => void;
}

export function CollectionSelectionToolbar({
  folders,
  groups,
  selectedCount,
  totalCount,
  onSelectAll,
  onCancelSelection,
  isDeleteDialogOpen,
  onOpenDeleteDialogChange,
  onConfirmBulkDelete,
}: CollectionSelectionToolbarProps) {
  const isAllSelected = selectedCount === totalCount && totalCount > 0;
  const [value, setValue] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const choices: { action: BulkAction; value: string; label: string }[] = [
    ...folders.map(({ id, name }) => ({ action: { kind: "move" as const, folder: id },
      value: "folder-" + id, label: "Pindahkan ke " + name })),
    ...statuses.map(([status, label]) => ({ action: { kind: "status" as const, status },
      value: status, label: "Status: " + label })),
    { action: { kind: "read" }, value: "read", label: "Tandai sudah dibaca" },
    { action: { kind: "unread" }, value: "unread", label: "Tandai belum dibaca" },
    { action: { kind: "offline" }, value: "offline", label: "Hapus unduhan selesai" },
  ];
  const choice = choices.find((entry) => entry.value === value);

  async function apply() {
    if (!choice || busy || !selectedCount || selectedCount !== groups.length) return;
    setBusy(true);
    try {
      const undo = await applyBulk(groups, choice.action);
      onCancelSelection();
      document.querySelector<HTMLButtonElement>("[data-folder-trigger]")?.focus();
      toast.success(`${selectedCount} judul diperbarui`, {
        description: choice.label,
        duration: 10_000,
        action: { label: "Urungkan", onClick: async () => {
          try {
            await undo();
            toast.success("Perubahan dibatalkan", { description: "Koleksi kembali ke kondisi sebelumnya." });
          } catch {
            toast.error("Pembatalan gagal", { description: "Periksa kondisi koleksi." });
          }
        } },
      });
    } catch (error) {
      toast.error("Perubahan gagal", { description: error instanceof Error ? error.message : "Coba lagi." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="koma-panel mb-4 flex flex-wrap items-center justify-between gap-3 p-3 animate-in fade-in slide-in-from-top-2 duration-200">
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onSelectAll}
            disabled={!totalCount || busy}
            className="text-xs font-bold"
          >
            {isAllSelected ? "Batal Semua" : "Pilih Semua"}
          </Button>
          <span className="font-mono text-xs font-bold text-text-muted">
            {selectedCount} terpilih
          </span>
        </div>

        <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
          <select aria-label="Tindakan untuk pilihan" value={choice?.value ?? ""} disabled={!selectedCount || busy}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-border-default bg-surface-raised px-2 text-sm focus-visible:ring-2 focus-visible:ring-accent"
            onChange={(event) => setValue(event.target.value)}>
            <option value="">Pilih tindakan</option>
            {choices.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
          <Button size="sm" disabled={!choice || busy || !selectedCount || selectedCount !== groups.length}
            onClick={apply}>Terapkan</Button>
        </div>
        {choice?.action.kind === "move" && (
          <p className="basis-full text-xs text-text-secondary">Judul akan dihapus dari semua koleksi sebelumnya.</p>
        )}
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={onCancelSelection}
            disabled={busy}
            className="text-xs font-bold"
          >
            Selesai
          </Button>
          {selectedCount > 0 && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => onOpenDeleteDialogChange(true)}
              disabled={busy}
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
        description={`${selectedCount} komik akan dihapus dari daftar tersimpan. Kamu bisa menyimpannya lagi dari halaman Cari.`}
        confirmLabel="Hapus"
        cancelLabel="Batal"
        variant="danger"
        onConfirm={onConfirmBulkDelete}
      />
    </>
  );
}
