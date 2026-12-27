"use client";

import { useState } from "react";
import { toast } from "@/shared/lib/notify";
import { Button } from "@/components/ui/button";
import { captureFolderOwner } from "@/shared/lib/folder-suggestions";
import { cleanupPeriods, staleReading } from "@/shared/lib/library/reading-queue";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useSettingsStore } from "@/shared/store/settings-store";

type CleanupProps = {
  groups: Parameters<typeof staleReading>[0];
  history: Parameters<typeof staleReading>[1];
};

export function ReadingCleanup({ groups = [], history }: CleanupProps) {
  const statuses = useCollectionStore((s) => s.readingStatusByManga);
  const change = useCollectionStore((s) => s.changeReadingStatuses);
  const days = useSettingsStore((s) => s.readingCleanupDays);
  const setDays = useSettingsStore((s) => s.setReadingCleanupDays);
  const [undo, setUndo] = useState<{ keys: string[]; count: number; sameOwner: () => boolean }>();
  const canUndo = undo?.sameOwner() && undo.keys.some((key) => statuses[key] === "on-hold");
  if (!canUndo && !Object.values(statuses).includes("reading")) return null;
  const stale = staleReading(groups, history, statuses, days, Date.now());

  function apply() {
    if (canUndo && undo) {
      if (undo.sameOwner()) change(undo.keys, "on-hold", "reading");
      setUndo(undefined);
      return;
    }
    const sameOwner = captureFolderOwner();
    if (!sameOwner) {
      toast.error("Penyimpanan tidak tersedia", { description: "Coba lagi." });
      return;
    }
    if (!stale.length) return;
    const keys = change(stale.flat(), "reading", "on-hold");
    if (keys.length) setUndo({ keys, count: stale.length, sameOwner });
  }

  return (
    <details>
    <summary className="min-h-11 cursor-pointer py-3 text-sm">Kelola riwayat</summary>
    <section aria-label="Rapikan Lanjut Baca" className="mb-3 flex flex-wrap items-center gap-3 text-sm">
      <label className="flex items-center gap-2 text-text-secondary">
        Lama tidak dibaca
        <select value={days} onChange={(event) => setDays(Number(event.target.value))}
          className="min-h-11 rounded-lg border border-border-default bg-surface-raised px-2 text-text-primary focus-visible:ring-2 focus-visible:ring-accent">
          {cleanupPeriods.map((value) => <option key={value} value={value}>{value} hari</option>)}
        </select>
      </label>
      {(canUndo || stale.length > 0) && (
        <>
          <p role="status" className="min-w-0 flex-1 basis-44 text-xs text-text-secondary">
            {canUndo && undo ? undo.count + " bacaan ditunda. Riwayat tetap tersimpan."
              : stale.length + " bacaan belum dibuka selama lebih dari " + days + " hari."}
          </p>
          <Button variant="outline" onClick={apply}>
            {canUndo ? "Batalkan penundaan" : "Tunda " + stale.length + " bacaan"}
          </Button>
        </>
      )}
    </section>
    </details>
  );
}
