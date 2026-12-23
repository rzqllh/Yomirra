"use client";

import * as React from "react";
import { DownloadSimple, UploadSimple, ShieldWarning, FileText } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { performDryRun, executeCoordinatedRestore, triggerBackupDownload } from "@/shared/lib/backup-engine";
import type { DryRunPreview, ImportMode } from "@/shared/lib/backup-schema";
import { useTheme } from "next-themes";
import { toast } from "@/shared/lib/notify";
import { cn } from "@/shared/utils/cn";
import { motion, AnimatePresence } from "motion/react";

export interface BackupRestoreViewProps {
  onBack?: () => void;
  showIntro?: boolean;
  className?: string;
}

export function BackupRestoreView({ onBack, className, showIntro = true }: BackupRestoreViewProps) {
  const { theme, setTheme } = useTheme();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [selectedFileName, setSelectedFileName] = React.useState<string | null>(null);
  const [dryRun, setDryRun] = React.useState<DryRunPreview | null>(null);
  const [importMode, setImportMode] = React.useState<ImportMode>("merge");
  const [isProcessing, setIsProcessing] = React.useState(false);

  const handleExport = () => {
    try {
      const activeTheme = theme === "oled" || theme === "dark" ? "dark" : theme === "light" ? "light" : "system";
      triggerBackupDownload(activeTheme);
      toast.success("Cadangan diekspor", { description: "Berkas siap disimpan." });
    } catch {
      toast.error("Ekspor cadangan gagal", { description: "Coba ekspor ulang." });
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSelectedFileName(file.name);
    setIsProcessing(true);

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        const preview = performDryRun(content);
        setDryRun(preview);
      }
      setIsProcessing(false);
    };
    reader.onerror = () => {
      toast.error("Berkas cadangan tidak valid", { description: "Pilih berkas cadangan yang sesuai." });
      setIsProcessing(false);
    };
    reader.readAsText(file);
  };

  const resetState = () => {
    setSelectedFileName(null);
    setDryRun(null);
    setImportMode("merge");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleExecuteRestore = () => {
    if (!dryRun?.backupPayload) {
      toast.error("Cadangan kosong", { description: "Pilih berkas yang memiliki data untuk dipulihkan." });
      return;
    }

    try {
      setIsProcessing(true);
      const res = executeCoordinatedRestore(
        dryRun.backupPayload,
        importMode,
        (newTheme) => setTheme(newTheme)
      );

      if (res.success) {
        toast.success(`${res.restoredCount} komik berhasil dipulihkan`, {
          description: importMode === "merge" ? "Data baru digabungkan dengan data yang sudah ada." : "Data saat ini diganti dengan data dari cadangan.",
        });
        resetState();
        onBack?.();
      }
    } catch {
      toast.error("Data gagal dipulihkan", {
        description: "Koleksi bacaan kembali ke kondisi sebelum pemulihan.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className={cn("space-y-4", className)}>
      {showIntro && (
        <div className="p-4 rounded-xl bg-surface-raised border border-border-subtle flex items-start gap-3.5">
          <div className="flex size-10 items-center justify-center rounded-xl bg-accent/10 text-accent shrink-0">
            <FileText size={22} weight="regular" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-text-primary">Cadangan data</h3>
            <p className="text-xs text-text-muted mt-0.5 leading-relaxed">
              Simpan data riwayat dan koleksi ke berkas JSON atau pulihkan data dari berkas cadangan.
            </p>
          </div>
        </div>
      )}

      <AnimatePresence mode="wait">
        {!dryRun ? (
          <motion.div
            key="actions"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="flex flex-col gap-3"
          >
            <button
              type="button"
              onClick={handleExport}
              className="group relative w-full flex items-center gap-3.5 p-4 rounded-xl bg-surface-raised border border-border-subtle hover:border-accent/40 hover:bg-accent/5 transition-all text-left overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
            >
              <div className="shrink-0 flex items-center justify-center size-11 rounded-lg bg-accent/10 text-accent group-hover:scale-105 transition-transform duration-200">
                <DownloadSimple size={22} weight="regular" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="text-sm font-bold text-text-primary truncate">Ekspor cadangan</h4>
                <p className="text-xs text-text-muted mt-0.5 truncate">Unduh cadangan data lokal ke berkas JSON</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="group relative w-full flex items-center gap-3.5 p-4 rounded-xl bg-surface-raised border border-border-subtle hover:border-accent/40 hover:bg-accent/5 transition-all text-left overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
            >
              <div className="shrink-0 flex items-center justify-center size-11 rounded-lg bg-accent/10 text-accent group-hover:scale-105 transition-transform duration-200">
                <UploadSimple size={22} weight="regular" />
              </div>
              <div className="flex-1 min-w-0">
                <h4 className="text-sm font-bold text-text-primary truncate">Pulihkan dari cadangan</h4>
                <p className="text-xs text-text-muted mt-0.5 truncate">Pulihkan data dari berkas cadangan Yomirra.</p>
              </div>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileSelect}
              className="hidden"
            />
          </motion.div>
        ) : (
          <motion.div
            key="preview"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="flex flex-col gap-4"
          >
            {/* Selected File Box */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-text-muted pl-1">Berkas dipilih</span>
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-raised border border-border-subtle shadow-xs">
                <div className="flex items-center gap-3 overflow-hidden">
                  <div className="size-8 rounded-md bg-accent/10 flex items-center justify-center shrink-0">
                    <FileText size={16} className="text-accent" weight="regular" />
                  </div>
                  <span className="text-xs font-bold text-text-primary truncate">{selectedFileName}</span>
                </div>
                <button
                  type="button"
                  onClick={resetState}
                  className="text-xs font-bold text-text-secondary hover:text-text-primary px-3 py-1.5 min-h-11 rounded-md bg-surface-base border border-border-subtle hover:bg-surface-hover transition-colors shrink-0 cursor-pointer"
                >
                  Batal
                </button>
              </div>
            </div>

            {/* Validation State */}
            {dryRun.errors.length > 0 ? (
              <div className="p-4 rounded-xl bg-semantic-error/10 border border-semantic-error/20 text-semantic-error shadow-xs">
                <span className="font-bold flex items-center gap-2 mb-2 text-sm">
                  <ShieldWarning size={20} weight="fill" /> Berkas tidak dapat digunakan ({dryRun.errors.length})
                </span>
                <p className="text-xs opacity-90">
                  Periksa berkas cadangan, lalu coba lagi.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex flex-col justify-center p-3.5 rounded-xl bg-surface-raised border border-border-subtle shadow-xs">
                    <span className="text-xs font-semibold text-text-muted mb-0.5">Data valid</span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-extrabold text-text-primary">{dryRun.validLibraryCount + dryRun.validHistoryCount}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold mt-1">
                      <span className="text-semantic-success bg-semantic-success/10 px-1.5 py-0.5 rounded-md">+{dryRun.addedCount} baru</span>
                      <span className="text-accent bg-accent/10 px-1.5 py-0.5 rounded-md">{dryRun.replacedCount} diperbarui</span>
                    </div>
                  </div>

                  <div className="flex flex-col justify-center p-3.5 rounded-xl bg-surface-raised border border-border-subtle shadow-xs">
                    <span className="text-xs font-semibold text-text-muted mb-0.5">Data yang perlu diperiksa</span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-extrabold text-text-primary">{dryRun.existingConflictCount + dryRun.duplicateInPayloadCount}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold mt-1">
                      <span className="text-semantic-warning bg-semantic-warning/10 px-1.5 py-0.5 rounded-md">{dryRun.existingConflictCount} konflik</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2 mt-1">
                  <span className="text-xs font-semibold text-text-muted block pl-1">Cara memulihkan</span>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setImportMode("merge")}
                      className={cn(
                        "relative p-3.5 rounded-md border text-left transition-all overflow-hidden outline-none cursor-pointer",
                        importMode === "merge"
                          ? "border-accent bg-accent-dim shadow-xs"
                          : "border-border-subtle bg-surface-raised hover:bg-surface-hover"
                      )}
                    >
                      <span className={cn("block text-xs font-bold", importMode === "merge" ? "text-accent" : "text-text-primary")}>Gabungkan</span>
                      <span className="block text-xs text-text-muted mt-1 leading-relaxed">
                        Data lama tetap aman. Tambahkan item baru.
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode("replace")}
                      className={cn(
                        "relative p-3.5 rounded-md border text-left transition-all overflow-hidden outline-none cursor-pointer",
                        importMode === "replace"
                          ? "border-semantic-error bg-semantic-error/10 shadow-xs"
                          : "border-border-subtle bg-surface-raised hover:bg-surface-hover"
                      )}
                    >
                      <span className={cn("block text-xs font-bold", importMode === "replace" ? "text-semantic-error" : "text-text-primary")}>Ganti data saat ini</span>
                      <span className="block text-xs text-text-muted mt-1 leading-relaxed">
                        Hapus semua data lokal dan ganti dengan data dari berkas cadangan.
                      </span>
                    </button>
                  </div>
                </div>

                <Button
                  onClick={handleExecuteRestore}
                  disabled={isProcessing}
                  variant={importMode === "replace" ? "destructive" : "accent"}
                  className="w-full min-h-12 rounded-md font-bold text-sm shadow-xs mt-1"
                >
                  {isProcessing ? "Memproses…" : "Pulihkan data"}
                </Button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export interface BackupRestoreModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BackupRestoreModal({ isOpen, onOpenChange }: BackupRestoreModalProps) {
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md rounded-2xl p-6 bg-surface-overlay/95 backdrop-blur-2xl border border-border-glass shadow-glass overflow-hidden flex flex-col gap-0">
        <DialogTitle className="sr-only">Cadangan & Pemulihan</DialogTitle>
        <DialogDescription className="sr-only">Ekspor atau impor data lokal Yomirra</DialogDescription>
        <BackupRestoreView onBack={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
