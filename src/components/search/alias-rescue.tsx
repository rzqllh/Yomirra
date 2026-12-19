"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MagnifyingGlassPlus } from "@phosphor-icons/react";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { MangaGrid } from "@/components/komik/manga-grid";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/shared/api-client";
import { useSettingsStore } from "@/shared/store/settings-store";

export function AliasRescue({ query, sourceIds, automatic }: {
  query: string;
  sourceIds: string[];
  automatic: boolean;
}) {
  const [requested, setRequested] = useState(false);
  const filter = useDealbreakers();
  const viewMode = useSettingsStore((s) => s.listingViewMode);
  const hideNsfw = useSettingsStore((s) => s.hideNsfw);
  const showNonExplicit = useSettingsStore((s) => s.showNonExplicit);
  const languages = useSettingsStore((s) => s.preferredLanguages);
  const active = automatic || requested;
  const lookup = useQuery({
    queryKey: ["title-alias", query, sourceIds, hideNsfw, showNonExplicit, languages],
    // Share the pending POST across remounts. Cancelling it after dispatch can spend quota twice.
    queryFn: () => apiClient.resolveAlias(query, sourceIds, automatic ? "empty" : "explicit"),
    enabled: active,
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!active) {
    return (
      <Button className="mb-4" variant="outline" size="sm" onClick={() => setRequested(true)}>
        <MagnifyingGlassPlus aria-hidden /> Cari lintas judul alternatif
      </Button>
    );
  }
  if (lookup.isFetching) {
    return <p role="status" className="mb-4 text-sm text-text-secondary">Mencari judul alternatif…</p>;
  }
  const result = lookup.data;
  if (!result?.ok || !result.items.length) {
    return (
      <div className="mb-5 space-y-2">
        <p role="status" className="text-sm text-text-secondary">
          {!result?.ok || result.partial
            ? "Pencarian judul alternatif belum tersedia sepenuhnya."
            : "Belum ada judul alternatif yang cocok di sumber aktif."}
        </p>
        <Button variant="outline" size="sm" onClick={() => {
          if (typeof window !== "undefined") window.dispatchEvent(new Event("focus-search-input"));
        }}>Ubah kata kunci</Button>
        {(!result?.ok || result.partial) && (
          <Button variant="ghost" size="sm" onClick={() => void lookup.refetch()}>Coba lagi</Button>
        )}
      </div>
    );
  }
  const results = filter(result.items, (item) => item.manga);
  return (
    <section aria-label="Hasil judul alternatif" className="mb-6 space-y-3">
      <h2 className="text-base font-bold text-text-primary">Judul alternatif</h2>
      {result.partial && <p role="status" className="text-xs text-text-secondary">Sebagian sumber belum merespons.</p>}
      {results.notice}
      <MangaGrid viewMode={viewMode}>
        {results.items.map((item) => results.protect(item,
          <MangaCard key={item.manga.canonicalId ?? JSON.stringify([item.sourceId, item.manga.id])}
            manga={item.manga} sourceId={item.sourceId} explicitSearchSourceIds={sourceIds}
            variant={viewMode === "compact" ? "list" : "grid"} />
        ))}
      </MangaGrid>
    </section>
  );
}
