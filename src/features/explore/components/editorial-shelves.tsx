"use client";

import { useQuery } from "@tanstack/react-query";
import { Books } from "@phosphor-icons/react";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { MangaGrid } from "@/components/komik/manga-grid";
import { EmptyState } from "@/components/states/empty-state";
import { ErrorState } from "@/components/states/error-state";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/shared/api-client";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

export function EditorialShelves({ sourceId, sourceLabel, onBack }: {
  sourceId: string;
  sourceLabel?: string;
  onBack: () => void;
}) {
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const filter = useDealbreakers();
  const hideNsfw = useSettingsStore((s) => s.hideNsfw);
  const showNonExplicit = useSettingsStore((s) => s.showNonExplicit);
  const viewMode = useSettingsStore((s) => s.listingViewMode);
  const { data, isError, refetch } = useQuery({
    queryKey: ["editorial-shelves", sourceId, disabled, hideNsfw, showNonExplicit],
    queryFn: ({ signal }) => apiClient.getEditorialShelves(sourceId, signal),
    retry: false,
  });
  const back = <Button variant="outline" onClick={onBack}>Kembali ke katalog</Button>;
  if (isError) return (
    <ErrorState title="Pilihan pekan ini belum bisa dimuat" description="Coba lagi atau kembali ke katalog."
      onRetry={() => void refetch()} action={back} />
  );
  if (!data) return <p role="status" className="text-sm text-text-secondary">Memuat pilihan pekan ini…</p>;
  if (!data.length) return (
    <EmptyState icon={<Books size={36} />} title="Belum ada pilihan pekan ini"
      description="Coba sumber lain atau temukan komik di katalog." action={back} />
  );

  return (
    <section aria-label="Pilihan pekan ini" className="min-w-0 space-y-6">
      {sourceLabel && <p className="text-sm text-text-secondary">{sourceLabel}</p>}
      {data.map((shelf) => {
        const results = filter(shelf.items, (item) => item.manga);
        return (
          <section key={shelf.slug} aria-label={shelf.title} className="min-w-0 space-y-3">
            <div className="space-y-1 wrap-anywhere">
              <h2 className="font-display text-lg font-bold text-text-primary">{shelf.title}</h2>
              {shelf.subtitle && <p className="text-sm text-text-secondary">{shelf.subtitle}</p>}
            </div>
            {results.notice}
            <MangaGrid viewMode={viewMode}>
              {results.items.map((item) => results.protect(item,
                <MangaCard key={item.manga.canonicalId} sourceId={item.sourceId} manga={item.manga}
                  allowDetailFetch={false} variant={viewMode === "compact" ? "list" : "grid"} />
              ))}
            </MangaGrid>
          </section>
        );
      })}
    </section>
  );
}
