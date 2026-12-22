"use client";

import { useEffect, useRef, useState } from "react";
import { Sparkle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/states/empty-state";
import { MangaGrid } from "@/components/komik/manga-grid";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { apiClient } from "@/shared/api-client";
import type { SearchHit } from "@/shared/types/search";

export function VibeSearch({ initialQuery, onKeyword }: {
  initialQuery: string;
  onKeyword: (query: string, unavailable: boolean) => void;
}) {
  const [value, setValue] = useState(initialQuery.slice(0, 300));
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<SearchHit[] | null>(null);
  const filter = useDealbreakers();
  const results = filter(items ?? [], (item) => item.manga);
  const active = useRef<AbortController | null>(null);
  const selected = useSearchFilterStore((s) => s.hasCustomizedSources ? s.selectedSources : null);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const viewMode = useSettingsStore((s) => s.listingViewMode);
  const query = value.trim();

  useEffect(() => () => active.current?.abort(), []);

  function change(text: string) {
    active.current?.abort();
    setValue(text);
    setBusy(false);
    setItems(null);
  }

  async function submit() {
    if (!query || busy || selected?.length === 0) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const scope = selected ? { sourceIds: selected } : { disabledSourceIds: disabled };
      const result = await apiClient.searchVibe(query, scope, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) onKeyword(query, true);
      else setItems(result.items);
    } catch {
      if (!controller.signal.aborted) onKeyword(query, true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <CatalogControls label="Cari berdasarkan suasana" className="space-y-2 p-3 sm:p-4">
        <label htmlFor="vibe-search" className="block text-sm font-bold text-text-primary">
          Suasana atau alur seperti apa yang kamu cari?
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <SearchInput
            id="vibe-search" variant="solid" value={value} maxLength={300}
            placeholder="Misalnya, fantasi gelap tanpa romansa"
            onChange={(event) => change(event.target.value)} onClear={() => change("")}
            onSubmitAction={submit} autoComplete="off" containerClassName="min-h-11 min-w-0"
          />
          <Button type="button" variant="primary" loading={busy}
            disabled={!query || selected?.length === 0} onClick={submit}>
            Cari vibe
          </Button>
        </div>
        {selected?.length === 0 && (
          <p role="status" className="text-xs text-text-secondary">Pilih sumber di mode Judul untuk mulai mencari.</p>
        )}
      </CatalogControls>
      {busy && <p role="status" className="text-sm text-text-secondary">Mencocokkan suasana…</p>}
      {items?.length === 0 && !busy && (
        <EmptyState showThoughtDots={false} icon={<Sparkle size={36} />} title="Belum ada komik dengan suasana ini"
          description="Coba deskripsi yang lebih singkat atau cari dengan kata kunci."
          action={<Button variant="outline" onClick={() => onKeyword(query, false)}>Cari dengan kata kunci</Button>} />
      )}
      {items && items.length > 0 && (
        <section aria-label="Hasil pencarian vibe" className="space-y-3">
          <h2 aria-live="polite" className="text-sm font-bold text-text-primary">{results.items.length} komik paling sesuai</h2>
          {results.notice}
          <MangaGrid viewMode={viewMode}>
            {results.items.map((item) => results.protect(item,
              <MangaCard key={item.manga.canonicalId} sourceId={item.sourceId} manga={item.manga}
                allowDetailFetch={false}
                explicitSearchSourceIds={selected ?? undefined}
                variant={viewMode === "compact" ? "list" : "grid"} />
            ))}
          </MangaGrid>
        </section>
      )}
    </>
  );
}
