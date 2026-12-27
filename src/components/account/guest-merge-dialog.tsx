"use client";

import * as React from "react";
import { useGuestMergeStore } from "@/shared/store/guest-merge-store";
import {
  executeGuestMerge,
  fetchCloudSnapshot,
  computeMergeDiff,
  MergeStrategy,
} from "@/shared/lib/guest-merge-engine";
import { useAuth } from "@/shared/hooks/use-auth";
import { planVerifiedAliasPreferenceMerge } from "@/shared/lib/canonical-preference-alias";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  GitMerge,
  Warning,
  Bookmarks,
  CloudCheck,
  ShieldCheck,
  ArrowsClockwise,
  WarningCircle,
  ArrowClockwise,
} from "@phosphor-icons/react";
import { toast } from "@/shared/lib/notify";
import { cn } from "@/shared/utils/cn";

function getGuestMergeErrorMessage(message: string | undefined, fallback: string): string {
  if (message === "Koneksi Firebase tidak tersedia untuk melakukan commit.") return "Data cloud belum bisa disimpan.";
  if (message === "Koneksi Firebase tidak tersedia untuk membaca data cloud.") return "Data cloud belum bisa dimuat.";
  return message || fallback;
}

export function GuestMergeDialog() {
  const {
    isMergePending,
    pendingUser,
    guestSnapshot,
    cloudSnapshot,
    diff,
    mergeError,
    startMergeReview,
    resolveMergeReview,
    cancelMergeReview,
  } = useGuestMergeStore();

  const { logout } = useAuth();
  const [strategy, setStrategy] = React.useState<MergeStrategy>("merge");
  const [confirmedDestructive, setConfirmedDestructive] = React.useState(false);
  const [isExecuting, setIsExecuting] = React.useState(false);
  const [isRetryingSnapshot, setIsRetryingSnapshot] = React.useState(false);
  const [requiresCloudRefresh, setRequiresCloudRefresh] = React.useState(false);
  const [preferenceDecisions, setPreferenceDecisions] = React.useState<Record<string, string>>({});

  if (!isMergePending) {
    return null;
  }

  // Fail-closed snapshot error state
  if (mergeError) {
    const handleRetry = async () => {
      setIsRetryingSnapshot(true);
      try {
        const guestLib = useLibraryStore.getState().items || {};
        const guestHist = useHistoryStore.getState().items || {};
        const guestPreferredSources = {
          ...(useSettingsStore.getState().perTitleSourcePreferences || {}),
        };
        const currentGuestSnapshot = {
          library: guestLib,
          history: guestHist,
          preferredSources: guestPreferredSources,
        };

        const fetchedCloud = await fetchCloudSnapshot(mergeError.user.uid);
        const computedDiff = computeMergeDiff(currentGuestSnapshot, fetchedCloud);

        startMergeReview({
          user: mergeError.user,
          guestSnapshot: currentGuestSnapshot,
          cloudSnapshot: fetchedCloud,
          diff: computedDiff,
        });
        toast.success("Data akun siap ditinjau", { description: "Periksa perbedaan dengan data perangkat ini." });
      } catch (err: any) {
        toast.error("Data cloud gagal dibaca", {
          description: getGuestMergeErrorMessage(err?.message, "Koneksi cloud masih terganggu. Coba lagi nanti."),
        });
      } finally {
        setIsRetryingSnapshot(false);
      }
    };

    const handleCancelAuth = async () => {
      try {
        await logout();
      } finally {
        cancelMergeReview();
        toast.info("Proses masuk dibatalkan", {
          description: "Data lokal tetap terlindungi. Kamu kembali ke mode tamu.",
        });
      }
    };

    return (
      <Dialog
        open={isMergePending}
        onOpenChange={(open) => {
          if (!open && !isRetryingSnapshot) {
            void handleCancelAuth();
          }
        }}
      >
        <DialogContent className="w-full max-w-md rounded-xl border border-status-error-fg/30 bg-surface-raised p-5 sm:p-6 shadow-2xl space-y-4">
          <DialogHeader className="text-left">
            <div className="flex items-start gap-3">
              <div className="size-10 rounded-xl bg-status-error-bg/60 border border-status-error-fg/30 flex items-center justify-center text-status-error-fg shrink-0 mt-0.5">
                <WarningCircle size={22} weight="regular" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-text-primary">
                  Gagal Membaca Data Cloud
                </DialogTitle>
                <DialogDescription className="text-xs text-text-muted mt-1 leading-relaxed">
                  Yomirra mendeteksi akunmu memiliki sesi aktif, tetapi informasi akun belum dapat dimuat untuk verifikasi penggabungan: <strong className="text-status-error-fg">{getGuestMergeErrorMessage(mergeError.errorMessage, "Data cloud belum bisa dimuat.")}</strong>.
                </DialogDescription>
                <p className="text-xs text-text-secondary mt-1.5">
                  Data bacaan di perangkat ini tetap aman dan tidak berubah. Sinkronisasi baru bisa dilanjutkan setelah data cloud terverifikasi.
                </p>
              </div>
            </div>
          </DialogHeader>

          <DialogFooter className="pt-2 flex flex-col sm:flex-row items-center gap-2 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={handleCancelAuth}
              disabled={isRetryingSnapshot}
              className="w-full sm:w-auto flex-1 rounded-xl min-h-11 text-xs font-bold"
            >
              Batalkan Masuk Akun
            </Button>

            <Button
              type="button"
              variant="primary"
              onClick={handleRetry}
              loading={isRetryingSnapshot}
              className="w-full sm:w-auto flex-1 rounded-xl min-h-11 text-xs font-bold"
            >
              <ArrowClockwise size={16} weight="regular" className={cn(isRetryingSnapshot && "animate-spin")} />
              Coba Lagi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (!pendingUser || !guestSnapshot || !cloudSnapshot || !diff) {
    return null;
  }

  const guestLibCount = Object.keys(guestSnapshot.library || {}).length;
  const guestHistCount = Object.keys(guestSnapshot.history || {}).length;
  const cloudLibCount = Object.keys(cloudSnapshot.library || {}).length;
  const cloudHistCount = Object.keys(cloudSnapshot.history || {}).length;
  const preferencePlan = planVerifiedAliasPreferenceMerge(
    guestSnapshot.preferredSources ?? {}, cloudSnapshot.preferredSources ?? {},
    Object.values(guestSnapshot.library ?? {}), Object.values(cloudSnapshot.library ?? {}),
    preferenceDecisions,
  );

  const handleCancel = async () => {
    try {
      await logout();
    } finally {
      cancelMergeReview();
      toast.info("Proses masuk dibatalkan", {
        description: "Data lokal tetap aman dan tidak berubah di perangkat ini.",
      });
    }
  };

  const refreshSnapshot = async () => {
    setIsRetryingSnapshot(true);
    try {
      const currentGuest = {
        library: useLibraryStore.getState().items,
        history: useHistoryStore.getState().items,
        preferredSources: useSettingsStore.getState().perTitleSourcePreferences,
      };
      const latestCloud = await fetchCloudSnapshot(pendingUser.uid);
      if (useGuestMergeStore.getState().pendingUser?.uid !== pendingUser.uid) return;
      const latestDiff = computeMergeDiff(currentGuest, latestCloud);
      startMergeReview({
        user: pendingUser,
        guestSnapshot: currentGuest,
        cloudSnapshot: latestCloud,
        diff: latestDiff,
      });
      setConfirmedDestructive(false);
      setPreferenceDecisions({});
      setRequiresCloudRefresh(false);
    } catch (error) {
      toast.error("Data cloud belum bisa diperiksa", {
        description: getGuestMergeErrorMessage(error instanceof Error ? error.message : undefined, "Coba lagi saat koneksi tersedia."),
      });
    } finally {
      setIsRetryingSnapshot(false);
    }
  };

  const handleApply = async () => {
    if (requiresCloudRefresh) return;
    if (strategy === "merge" && !preferencePlan.canCommit) {
      toast.warning("Pilihan sumber belum lengkap", { description: "Pilih sumber untuk setiap konflik." });
      return;
    }
    if (strategy === "cloud-replace" && !confirmedDestructive) {
      toast.error("Konfirmasi diperlukan", {
        description: "Centang kotak konfirmasi sebelum melanjutkan.",
      });
      return;
    }

    setIsExecuting(true);
    try {
      const result = await executeGuestMerge({
        uid: pendingUser.uid,
        strategy,
        guestSnapshot,
        cloudSnapshot,
        preferenceDecisions,
      });

      useSyncDiagnosticsStore.getState().recordSuccessfulCommit({
        uid: pendingUser.uid,
        domains: [
          { domain: "library", successfulWriteCount: 0, verifiedReadCount: cloudLibCount },
          { domain: "history", successfulWriteCount: 0, verifiedReadCount: cloudHistCount },
        ],
      });
      resolveMergeReview();
      toast.success(
        strategy === "merge" ? "Data digabungkan di perangkat ini" : "Data cloud berhasil diterapkan",
        {
          description:
            strategy === "merge"
              ? `${result.stats.libraryCount} komik dan ${result.stats.historyCount} riwayat digabungkan secara lokal. Tidak ada data yang dikirim ke cloud.`
              : "Data akun Google sudah diterapkan ke perangkat ini. Cadangan sesi tamu tersimpan di perangkat ini.",
        }
      );
    } catch (err: unknown) {
      console.error("Failed to execute guest merge", err);
      if (err instanceof Error && err.message.startsWith("GUEST_REVIEW_STALE_")) {
        setRequiresCloudRefresh(true);
        toast.error("Data berubah saat ditinjau", {
          description: "Periksa ulang data, lalu konfirmasi. Tidak ada perubahan yang dikirim ke cloud.",
        });
      } else {
        toast.error("Penyelarasan gagal", {
          description: getGuestMergeErrorMessage(err instanceof Error ? err.message : undefined, "Data lokal tetap tersimpan. Periksa koneksi, lalu coba lagi."),
        });
      }
    } finally {
      setIsExecuting(false);
    }
  };

  return (
    <Dialog
      open={isMergePending}
      onOpenChange={(open) => {
        if (!open && !isExecuting) {
          void handleCancel();
        }
      }}
    >
      <DialogContent className="w-full max-w-lg rounded-xl border border-border-default/80 bg-surface-raised p-5 sm:p-6 shadow-2xl space-y-5 max-h-9/10 overflow-y-auto">
        <DialogHeader className="text-left">
          <div className="flex items-start gap-3">
            <div className="size-10 rounded-xl bg-accent/15 border border-accent/25 flex items-center justify-center text-accent shrink-0 mt-0.5">
              <GitMerge size={22} weight="regular" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <DialogTitle className="text-lg font-bold text-text-primary">
                  Penyelarasan Data Tamu &amp; Akun
                </DialogTitle>
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-accent/10 text-accent border border-accent/20">
                  Data lokal terlindungi
                </span>
              </div>
              <DialogDescription className="text-xs text-text-muted mt-1 leading-relaxed">
                Kamu telah masuk sebagai <strong className="text-text-primary">{pendingUser.displayName || pendingUser.email}</strong>.
                Ada data bacaan di perangkat ini dan di akun cloud. Pilih cara menyelaraskan data sebelum melanjutkan.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Snapshot Summary Cards */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-surface-base/80 border border-border-subtle/80 space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-text-secondary">
              <Bookmarks size={15} weight="regular" className="text-accent" />
              <span>Data lokal (tamu)</span>
            </div>
            <div className="text-xs text-text-muted space-y-0.5">
              <p><strong className="text-text-primary">{guestLibCount}</strong> komik tersimpan</p>
              <p><strong className="text-text-primary">{guestHistCount}</strong> riwayat baca</p>
              <p><strong className="text-text-primary">{Object.keys(guestSnapshot.preferredSources ?? {}).length}</strong> sumber utama</p>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-surface-base/80 border border-border-subtle/80 space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-text-secondary">
              <CloudCheck size={16} weight="regular" className="text-accent" />
              <span>Data akun cloud</span>
            </div>
            <div className="text-xs text-text-muted space-y-0.5">
              <p><strong className="text-text-primary">{cloudLibCount}</strong> komik di cloud</p>
              <p><strong className="text-text-primary">{cloudHistCount}</strong> riwayat di cloud</p>
              <p><strong className="text-text-primary">{Object.keys(cloudSnapshot.preferredSources ?? {}).length}</strong> sumber utama</p>
            </div>
          </div>
        </div>

        {/* Diff & Conflict Highlight */}
        {diff.conflictingLibrary.length > 0 && (
          <div className="p-3 rounded-xl bg-status-info-bg/40 border border-status-info-fg/20 text-xs space-y-2">
            <div className="flex items-center gap-1.5 font-bold text-text-primary">
              <ShieldCheck size={16} weight="regular" className="text-accent" />
              <span>Penggabungan Riwayat Aman</span>
            </div>
            <p className="text-xs text-text-secondary leading-relaxed">
              Ada {diff.conflictingLibrary.length} komik yang datanya tumpang tindih. Jika memilih <strong>Gabungkan</strong>, Yomirra mempertahankan pencapaian baca tertinggi yang terverifikasi dan posisi baca masing-masing chapter tanpa kehilangan progres baca.
            </p>
            <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
              {diff.conflictingLibrary.map((c) => (
                <div key={c.id} className="text-xs p-1.5 rounded bg-surface-base/60 border border-border-subtle/40 flex items-center justify-between">
                  <span className="font-semibold text-text-primary truncate max-w-7/12">{c.title}</span>
                  <span className="text-xs text-accent font-medium">{c.resolvedMilestoneChapter}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* All preferred-source conflicts are presented in one review, never
            resolved by last-write-wins or another title's chapter progress. */}
        {(diff.conflictingPreferredSources?.length ?? 0) > 0 && (
          <section className="space-y-3 rounded-xl border border-border-default bg-surface-base p-3"
            aria-label="Konflik sumber utama">
            <h3 className="text-sm font-bold text-text-primary">
              Pilih sumber utama ({diff.conflictingPreferredSources?.length ?? 0} judul)
            </h3>
            <p className="text-xs text-text-secondary">
              Ada lebih dari satu pilihan sumber untuk karya yang sama, termasuk ketika ID judul tersimpan di perangkat dan akun berbeda.
              Pilih satu sumber untuk tiap karya sebelum sinkronisasi.
            </p>
            <div className="max-h-48 overflow-y-auto space-y-2">
              {(diff.conflictingPreferredSources ?? []).map((conflict, index) => (
                <label key={conflict.canonicalId} className="block space-y-1">
                  <span className="block text-xs font-semibold text-text-primary break-all">{conflict.title || `Komik ${index + 1}`}</span>
                  <select
                    className="w-full min-h-11 rounded-lg border border-border-default bg-surface-raised px-3 text-sm text-text-primary"
                    value={preferenceDecisions[conflict.canonicalId] ?? ""}
                    onChange={event => setPreferenceDecisions(prev => ({
                      ...prev, [conflict.canonicalId]: event.target.value,
                    }))}
                  >
                    <option value="">Pilih sumber utama…</option>
                    {conflict.choices.map(sourceId => (
                      <option key={sourceId} value={sourceId}>
                        {getSourceMetadata(sourceId)?.name ?? sourceId}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </section>
        )}

        {/* Strategy Selector */}
        <div className="space-y-2.5">
          <label className="text-xs font-bold text-text-primary block">
            Pilih Strategi Penyelarasan:
          </label>

          <button
            type="button"
            onClick={() => {
              setStrategy("merge");
              setConfirmedDestructive(false);
            }}
            className={cn(
              "w-full text-left p-3.5 rounded-xl border transition-all flex items-start gap-3",
              strategy === "merge"
                ? "bg-accent/10 border-accent text-text-primary shadow-xs"
                : "bg-surface-base/50 border-border-subtle/80 hover:bg-surface-hover/50 text-text-secondary"
            )}
          >
            <div className="mt-0.5">
              <div
                className={cn(
                  "size-4 rounded-full border flex items-center justify-center",
                  strategy === "merge" ? "border-accent bg-accent" : "border-border-default"
                )}
              >
                {strategy === "merge" && <div className="size-1.5 rounded-full bg-accent-on" />}
              </div>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-text-primary">
                  1. Gabungkan Data (Direkomendasikan)
                </span>
                <span className="text-xs font-semibold px-1.5 py-0.5 rounded bg-status-success-bg text-status-success-fg border border-status-success-fg/30">
                  Aman
                </span>
              </div>
              <p className="text-xs text-text-muted mt-1 leading-relaxed">
                Menggabungkan Library dan riwayat di perangkat ini tanpa mengubah data cloud.
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setStrategy("cloud-replace")}
            className={cn(
              "w-full text-left p-3.5 rounded-xl border transition-all flex items-start gap-3",
              strategy === "cloud-replace"
                ? "bg-status-warning-bg/30 border-status-warning-fg/60 text-text-primary shadow-xs"
                : "bg-surface-base/50 border-border-subtle/80 hover:bg-surface-hover/50 text-text-secondary"
            )}
          >
            <div className="mt-0.5">
              <div
                className={cn(
                  "size-4 rounded-full border flex items-center justify-center",
                  strategy === "cloud-replace" ? "border-status-warning-fg bg-status-warning-fg" : "border-border-default"
                )}
              >
                {strategy === "cloud-replace" && <div className="size-1.5 rounded-full bg-accent-on" />}
              </div>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-text-primary">
                  2. Gunakan Data Cloud (Timpa Data Lokal)
                </span>
                <span className="text-xs font-semibold px-1.5 py-0.5 rounded bg-status-warning-bg text-status-warning-fg border border-status-warning-fg/30">
                  Destruktif
                </span>
              </div>
              <p className="text-xs text-text-muted mt-1 leading-relaxed">
                Gunakan data akun Google dan abaikan data sesi tamu di perangkat ini. Cadangan sesi tamu akan disimpan di perangkat ini.
              </p>
            </div>
          </button>
        </div>

        {/* Destructive Safeguard Confirmation */}
        {strategy === "cloud-replace" && (
          <div className="p-3 rounded-xl bg-status-warning-bg/40 border border-status-warning-fg/30 space-y-2 animate-in fade-in">
            <div className="flex items-center gap-1.5 text-xs font-bold text-status-warning-fg">
              <Warning size={16} weight="regular" />
              <span>Konfirmasi penggantian data</span>
            </div>
            <p className="text-xs text-text-secondary leading-relaxed">
              Data sesi tamu di perangkat ini akan diganti dengan data akun Google. Cadangan lokal dibuat otomatis sebelum penggantian.
            </p>
            <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                id="confirm-destructive-checkbox"
                checked={confirmedDestructive}
                onChange={(e) => setConfirmedDestructive(e.target.checked)}
                className="mt-0.5 rounded border-border-default text-accent focus:ring-accent"
              />
              <span className="text-xs font-semibold text-text-primary">
                Saya mengerti data lokal sesi tamu akan diganti dengan data cloud.
              </span>
            </label>
          </div>
        )}

        {requiresCloudRefresh && (
          <div role="alert" className="rounded-xl border border-status-warning-fg/40 bg-status-warning-bg/40 p-3 space-y-2">
            <p className="text-xs font-semibold text-text-primary">Data berubah sejak terakhir diperiksa.</p>
            <p className="text-xs text-text-secondary">
              Periksa ulang data cloud sebelum melanjutkan. Data lokal tidak diganti selama proses ini.
            </p>
            <Button type="button" variant="ghost" onClick={refreshSnapshot}
              loading={isRetryingSnapshot} disabled={isExecuting}>
              Periksa Ulang Data Cloud
            </Button>
          </div>
        )}

        <DialogFooter className="pt-2 flex flex-col sm:flex-row items-center gap-2.5 sm:gap-2.5">
          <Button
            type="button"
            variant="ghost"
            onClick={handleCancel}
            disabled={isExecuting}
            className="w-full sm:w-auto flex-1 rounded-xl min-h-11 text-xs font-bold"
          >
            Batalkan Masuk Akun
          </Button>

          <Button
            type="button"
            variant="primary"
            onClick={handleApply}
            loading={isExecuting}
            disabled={requiresCloudRefresh || (strategy === "merge" && !preferencePlan.canCommit) || (strategy === "cloud-replace" && !confirmedDestructive)}
            className="w-full sm:w-auto flex-1 rounded-xl min-h-11 text-xs font-bold"
          >
            <ArrowsClockwise size={16} weight="regular" className={cn(isExecuting && "animate-spin")} />
            Terapkan &amp; Lanjutkan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
