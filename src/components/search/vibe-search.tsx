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
import type { VibeSearchResult } from "@/shared/types/search";

export function VibeSearch({ initialQuery, onKeyword, visible = true }: {
  initialQuery: string;
  onKeyword: (query: string, unavailable: boolean) => void;
  visible?: boolean;
}) {
  const [value, setValue] = useState(initialQuery.slice(0, 300));
  const [busy, setBusy] = useState(false);
  const [storedResponse, setResponse] = useState<VibeSearchResult | null>(null);
  const [responseScope, setResponseScope] = useState("");
  const active = useRef<AbortController | null>(null);
  const selected = useSearchFilterStore((s) => s.hasCustomizedSources ? s.selectedSources : null);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const viewMode = useSettingsStore((s) => s.listingViewMode);
  const hideNsfw = useSettingsStore(s => s.hideNsfw);
  const showNonExplicit = useSettingsStore(s => s.showNonExplicit);
  const scopeKey = JSON.stringify([selected, disabled, hideNsfw, showNonExplicit]);
  const response = responseScope === scopeKey ? storedResponse : null;
  const items = response?.ok ? response.items : null;
  const filter = useDealbreakers();
  const results = filter(items ?? [], (item) => item.manga);
  const query = value.trim();

  useEffect(() => () => active.current?.abort(), [scopeKey]);
  useEffect(() => {
    if (!visible) active.current?.abort();
  }, [visible]);

  function change(text: string) {
    active.current?.abort();
    setValue(text);
    setBusy(false);
    setResponse(null);
  }

  async function submit() {
    if (!query || busy || selected?.length === 0) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResponseScope(scopeKey);
    setResponse(null);
    try {
      const scope = selected ? { sourceIds: selected } : { disabledSourceIds: disabled };
      const result = await apiClient.searchVibe(query, scope, controller.signal);
      if (controller.signal.aborted) return;
      setResponse(result);
    } catch {
      if (!controller.signal.aborted) setResponse({ ok: false, fallback: true });
    } finally {
      if (active.current === controller) setBusy(false);
    }
  }

  return (
    <>
      <CatalogControls label="Cari berdasarkan suasana" className="space-y-2 p-3 sm:p-4">
        <label htmlFor="vibe-search" className="block text-sm font-bold text-text-primary">
          Komik seperti apa yang ingin kamu baca?
        </label>
        <p className="text-xs leading-relaxed text-text-secondary">Cocok untuk menemukan bacaan baru berdasarkan genre, suasana, atau tema. Kamu tidak perlu tahu judulnya.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <SearchInput
            id="vibe-search" variant="solid" value={value} maxLength={300}
            placeholder="Contoh: romansa isekai harem"
            onChange={(event) => change(event.target.value)} onClear={() => change("")}
            onSubmitAction={submit} autoComplete="off" containerClassName="min-h-11 min-w-0"
          />
          <Button type="button" variant="primary" loading={busy}
            disabled={!query || selected?.length === 0} onClick={submit}>
            Temukan komik
          </Button>
        </div>
        {selected?.length === 0 && (
          <Button type="button" variant="outline" onClick={() =>
            useSearchFilterStore.setState({ hasCustomizedSources: false, selectedSources: null })}>
            Gunakan semua sumber aktif
          </Button>
        )}
      </CatalogControls>
      {busy && <p role="status" className="text-sm text-text-secondary">Mencocokkan suasana…</p>}
      {response && !response.ok && !busy && (
        <EmptyState showThoughtDots={false} icon={<Sparkle size={36} />} title="Belum bisa mencocokkan preferensimu"
          description="Pemeriksaan katalog belum berhasil. Coba lagi atau cari langsung dengan judul jika sudah tahu namanya."
          action={<Button variant="outline" onClick={submit}>Coba lagi</Button>} />
      )}
      {items?.length === 0 && !busy && (
        <EmptyState showThoughtDots={false} icon={<Sparkle size={36} />} title="Belum ada kecocokan di katalog"
          description="Coba kurangi satu genre atau ubah tema."
          action={<Button variant="outline" onClick={() => onKeyword(query, false)}>Cari dengan kata kunci</Button>} />
      )}
      {items && items.length > 0 && (
        <section aria-label="Hasil pencarian vibe" className="space-y-3">
          <h2 aria-live="polite" className="text-sm font-bold text-text-primary">{results.items.length} komik yang mungkin cocok</h2>
          {response?.ok && response.method === "catalog" && <p className="text-xs text-text-secondary">Hasil berdasarkan genre dan sinopsis.</p>}
          {results.notice}
          <MangaGrid viewMode={viewMode}>
            {results.items.map((item) => results.protect(item,
              <div key={item.manga.canonicalId ?? `${item.sourceId}:${item.manga.id}`} className="min-w-0 space-y-1.5">
                <MangaCard sourceId={item.sourceId} manga={item.manga}
                  allowDetailFetch={false} explicitSearchSourceIds={selected ?? undefined}
                  variant={viewMode === "compact" ? "list" : "grid"} />
                {item.match && <p className="px-1 text-xs leading-relaxed text-text-secondary">
                  <span className="font-semibold text-text-primary">{item.match.partial ? "Cocok sebagian" : item.match.matched.length ? "Sesuai pilihanmu" : "Sesuai filter"}</span>
                  {item.match.matched.length > 0 && ` · ${item.match.matched.join(", ")}`}
                  {item.match.missing.length > 0 && <span className="block">Belum terkonfirmasi: {item.match.missing.join(", ")}</span>}
                </p>}
              </div>
            ))}
          </MangaGrid>
        </section>
      )}
    </>
  );
}
