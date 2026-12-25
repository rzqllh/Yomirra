"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/shared/lib/notify";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/shared/api-client";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { scanLibrary, type LibraryMapping, type HygieneAction } from "@/shared/lib/library/hygiene";
import { collectExplicitNsfwRefs, isCanonicalBindingAvailable, isWorkContentVisible } from "@/shared/lib/work-resolution";
import { libraryItemKey } from "@/shared/lib/library-identity";
import { readBoundLocalOwner } from "@/shared/lib/local-data-owner";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSourceHealthStore } from "@/shared/store/source-health-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";

export function LibraryHygiene() {
  const saved = useLibraryStore((s) => s.items);
  const history = useHistoryStore((s) => s.items);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const overlay = useLibraryIdentityStore((s) => s.overlay);
  const health = useSourceHealthStore((s) => s.healthBySource);
  const { ids: nsfwSourceIds, status: nsfwStatus } = useNsfwSourceIds();
  const [busy, setBusy] = useState(false);
  const items = Object.values(saved);
  const explicitNsfwRefs = collectExplicitNsfwRefs([...items, ...Object.values(history)]);
  const allowed = (ref: { sourceId: string; mangaId: string }) => isWorkContentVisible({
    ...ref, hideNsfw: true, nsfwSourceIds, nsfwStatus, explicitNsfwRefs,
  });
  const eligible = items.filter((item) => item.isBookmarked !== false && allowed(item));
  const refs = eligible.filter((item) => item.sourceId.length <= 64 && item.mangaId.length <= 300 &&
    isCanonicalBindingAvailable(item, disabled)).map(({ sourceId, mangaId }) => ({ sourceId, mangaId }));
  const { data, isError, refetch, isFetching } = useQuery({
    queryKey: ["library-mappings", refs, disabled], enabled: refs.length > 0, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const rows: LibraryMapping[] = [];
      for (let i = 0; i < refs.length; i += 100) {
        signal.throwIfAborted();
        rows.push(...await apiClient.libraryMappings(refs.slice(i, i + 100), signal));
      }
      return rows;
    },
  });

  const scan = (now: number) => scanLibrary(eligible, data ?? [], health, overlay,
    (ref) => allowed(ref) && isCanonicalBindingAvailable(ref, disabled), now);
  // Wait for the first result so a conflicting mapping cannot briefly offer a merge.
  if (isFetching && !data) return null;
  const [action] = scan(Date.now());
  if (!action) return isError ? (
    <Button variant="ghost" disabled={isFetching} onClick={() => void refetch()}>Periksa sumber lagi</Button>
  ) : null;

  async function apply(proposal: HygieneAction) {
    const [fresh] = scan(Date.now());
    if (!fresh || fresh.target.sourceId !== proposal.target.sourceId || fresh.target.mangaId !== proposal.target.mangaId) {
      toast.warning("Kondisi sumber berubah", { description: "Periksa pilihan sumber sebelum melanjutkan." });
      void refetch();
      return;
    }
    setBusy(true);
    try {
      const owner = readBoundLocalOwner();
      const result = await useLibraryStore.getState().applyHygiene(fresh);
      if (owner !== readBoundLocalOwner()) return;
      if (!result) {
        toast.error("Perubahan belum tersimpan", { description: "Coba lagi." });
        return;
      }
      useSettingsStore.getState().setPerTitleSourcePreference(libraryItemKey(result), fresh.target.sourceId);
      toast.success(fresh.entries.length > 1 ? "Judul digabungkan" : "Sumber utama diganti", { description: "Perubahan diterapkan di Library." });
    } catch {
      toast.error("Perubahan gagal", { description: "Periksa akun dan coba lagi." });
    } finally {
      setBusy(false);
    }
  }

  const merge = action.entries.length > 1;
  const source = getSourceDisplayName(action.target.sourceId);
  return (
    <section aria-label="Periksa koleksi" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-raised p-3">
      <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
        <p className="text-sm font-bold">{action.entries[0].title}</p>
        <p className="text-xs text-text-secondary">
          {merge ? action.entries.length + " salinan. Gabungkan semua folder dan gunakan " + source + "."
            : "Sumber utama tidak merespons. Progres dan folder tetap tersimpan."}
          {action.lastReadChapter !== undefined && " Progres terjauh di chapter " + action.lastReadChapter + "."}
        </p>
      </div>
      <Button variant="outline" disabled={busy} onClick={() => void apply(action)}>
        {merge ? "Gabungkan" : "Pindah ke " + source}
      </Button>
    </section>
  );
}
