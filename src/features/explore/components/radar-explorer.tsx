"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Compass } from "@phosphor-icons/react";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { MangaGrid } from "@/components/komik/manga-grid";
import { EmptyState } from "@/components/states/empty-state";
import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { apiClient } from "@/shared/api-client";
import { radarFields, radarGroups, radarLabel } from "@/shared/lib/reader-radar";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

export function RadarExplorer({ sourceId, sourceLabel, onBack }: {
  sourceId: string;
  sourceLabel?: string;
  onBack: () => void;
}) {
  const [chips, setChips] = useState<string[]>([]);
  const filter = useDealbreakers();
  const [page, setPage] = useState(1);
  const viewMode = useSettingsStore((s) => s.listingViewMode);
  const hideNsfw = useSettingsStore((s) => s.hideNsfw);
  const showNonExplicit = useSettingsStore((s) => s.showNonExplicit);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const scope = JSON.stringify([sourceId, disabled, hideNsfw, showNonExplicit]);
  const { data, isPlaceholderData, isError, refetch } = useQuery({
    queryKey: ["reader-radar", scope, chips, page],
    queryFn: ({ signal }) => apiClient.getReaderRadar(sourceId, chips, page, signal),
    // Keep keyboard focus on the chips during filtering, but never retain facets across access changes.
    placeholderData: (previous, query) => query?.queryKey[1] === scope ? previous : undefined,
    staleTime: 5 * 60_000,
    retry: false,
  });

  function select(next: string[]) {
    setChips(next.sort());
    setPage(1);
  }

  if (isError) {
    return <ErrorState title="Radar pembaca belum bisa dimuat" description="Coba lagi atau kembali ke katalog."
      onRetry={() => void refetch()} action={<Button variant="outline" onClick={onBack}>Kembali ke katalog</Button>} />;
  }

  if (!data) return <p role="status" className="text-sm text-text-secondary">Memuat radar pembaca…</p>;
  const results = filter(data.items, (item) => item.manga);

  return (
    <section aria-label="Hasil radar pembaca" className="space-y-4">
      <CatalogControls label="Filter radar pembaca" className="space-y-3 p-3 sm:p-4">
        <p className="text-sm text-text-secondary">
          {sourceLabel && <strong>{sourceLabel} · </strong>}Komik harus cocok dengan semua pilihan.
        </p>
        {radarFields.map((field) => data.facets[field].length > 0 && (
          <fieldset key={field} className="min-w-0">
            <legend className="mb-1.5 text-xs font-bold text-text-primary">{radarGroups[field]}</legend>
            <div className="flex flex-wrap gap-2">
              {data.facets[field].map((value) => {
                const key = field + ":" + value;
                const selected = chips.includes(key);
                return (
                  <Button key={key} size="sm" variant="outline" selected={selected}
                    className="h-auto max-w-full whitespace-normal wrap-anywhere text-xs"
                    disabled={!selected && chips.length >= 32}
                    onClick={() => select(selected ? chips.filter((chip) => chip !== key) : [...chips, key])}>
                    {radarLabel(value)}
                  </Button>
                );
              })}
            </div>
          </fieldset>
        ))}
        {chips.length > 0 && <Button size="sm" variant="ghost" onClick={() => select([])}>Hapus semua pilihan</Button>}
      </CatalogControls>
      {isPlaceholderData ? (
        <p role="status" className="text-sm text-text-secondary">Memfilter komik…</p>
      ) : data.items.length ? (
        <>
          <p role="status" className="text-sm font-bold text-text-primary">{data.total} komik cocok</p>
          {results.notice}
          <MangaGrid viewMode={viewMode}>
            {results.items.map((item) => results.protect(item,
              <MangaCard key={item.manga.canonicalId} manga={item.manga} sourceId={item.sourceId}
                allowDetailFetch={false} variant={viewMode === "compact" ? "list" : "grid"} />
            ))}
          </MangaGrid>
        </>
      ) : (
        <EmptyState icon={<Compass size={36} />} title={chips.length ? "Tidak ada komik yang cocok" : "Belum ada data radar"}
          description={chips.length ? "Kurangi pilihan untuk melihat lebih banyak komik." : "Lihat komik lainnya di katalog."}
          action={chips.length || page > 1
            ? <Button variant="outline" onClick={() => select([])}>Atur ulang radar</Button>
            : <Button variant="outline" onClick={onBack}>Kembali ke katalog</Button>} />
      )}
      {(page > 1 || data.hasNextPage) && (
        <nav aria-label="Halaman radar" className="flex flex-wrap items-center justify-center gap-3">
          <Button size="sm" variant="outline" disabled={isPlaceholderData || page === 1}
            onClick={() => setPage(page - 1)}>Sebelumnya</Button>
          <span className="text-sm">{page}</span>
          <Button size="sm" variant="outline" disabled={isPlaceholderData || !data.hasNextPage}
            onClick={() => setPage(page + 1)}>Berikutnya</Button>
        </nav>
      )}
    </section>
  );
}
