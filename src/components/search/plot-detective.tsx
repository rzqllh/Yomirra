"use client";

import { useEffect, useRef, useState } from "react";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { apiClient } from "@/shared/api-client";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import type { PlotSearchResult } from "@/shared/types/search";

export function PlotDetective({ onTitle }: { onTitle: () => void }) {
  const selected = useSearchFilterStore((s) => s.hasCustomizedSources ? s.selectedSources : null);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const [clues, setClues] = useState("");
  const [result, setResult] = useState<PlotSearchResult | null>(null);
  const filter = useDealbreakers();
  const results = filter(result?.ok ? result.candidates : [], (item) => item.hit?.manga);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const canSubmit = Boolean(clues.trim()) && selected?.length !== 0 && !busy;

  useEffect(() => () => request.current?.abort(), []);

  async function submit() {
    if (!canSubmit) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setResult(null);
    try {
      const scope = selected ? { sourceIds: selected } : { disabledSourceIds: disabled };
      const data = await apiClient.searchPlot(clues.trim(), scope, controller.signal);
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setResult({ ok: false, fallback: true });
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <CatalogControls label="Cari dari petunjuk cerita" className="space-y-3 p-3 sm:p-4">
        <label htmlFor="plot-clues" className="block text-sm font-bold text-text-primary">
          Apa yang kamu ingat dari ceritanya?
        </label>
        <textarea
          id="plot-clues" ref={input} value={clues} maxLength={1200} rows={3}
          placeholder="Misalnya, pemburu peringkat E yang bertarung dengan dua belati."
          className="block w-full resize-y rounded-sm border border-ink-hairline bg-surface-raised p-3 text-base text-text-primary placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-accent"
          onChange={(event) => {
            request.current?.abort();
            setClues(event.target.value);
            setBusy(false);
            setResult(null);
          }}
        />
        <Button type="button" variant="primary" disabled={!canSubmit} loading={busy} onClick={submit}>
          Tebak judul
        </Button>
        {selected?.length === 0 && (
          <p role="status" className="text-xs text-text-secondary">Pilih sumber di mode Judul untuk mulai mencari.</p>
        )}
      </CatalogControls>
      {busy && <p role="status" className="text-sm text-text-secondary">Mencocokkan petunjuk dengan komik…</p>}
      {result && !result.ok && (
        <div className="space-y-3">
          <p role="status" className="text-sm text-text-secondary">
            Pencarian dari cerita belum tersedia. Coba lagi atau cari dengan judul.
          </p>
          <Button variant="outline" onClick={onTitle}>Kembali ke pencarian judul</Button>
        </div>
      )}
      {result?.ok && (
        <section aria-label="Tebakan judul" className="space-y-4">
          <h2 role="status" className="text-sm font-bold text-text-primary">{results.items.length} kemungkinan judul</h2>
          {results.notice}
          <ol className="divide-y divide-ink-hairline">
            {results.items.map((item) => {
              const { title, aliases, confidence, reason, hit, partial } = item;
              const summary = (
                <div key={hit?.manga.id ?? title} className="space-y-2">
                  {hit ? (
                    <MangaCard variant="list" manga={hit.manga} sourceId={hit.sourceId}
                      allowDetailFetch={false} explicitSearchSourceIds={selected ?? undefined} />
                  ) : (
                    <>
                      <h3 className="wrap-anywhere font-bold text-text-primary">{title}</h3>
                      <Badge variant="muted">
                        {partial ? "Ketersediaan belum bisa dipastikan" : "Belum tersedia di sumber aktif"}
                      </Badge>
                    </>
                  )}
                  <p className="text-sm text-text-secondary">
                    <span className="font-bold">{Math.round(confidence * 100)}% cocok</span>{reason && " · " + reason}
                  </p>
                  {aliases.length > 0 && (
                    <p className="wrap-anywhere text-xs text-text-muted">Judul lain · {aliases.join(" · ")}</p>
                  )}
                </div>
              );
              return <li key={title} className="py-4">{results.protect(item, summary)}</li>;
            })}
          </ol>
          <Button variant="outline" onClick={() => input.current?.focus()}>Ubah petunjuk</Button>
        </section>
      )}
    </>
  );
}
