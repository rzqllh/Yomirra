"use client";

import { useEffect, useRef, useState } from "react";
import { MangaCard } from "@/components/komik/card";
import { useDealbreakers } from "@/components/komik/dealbreaker-results";
import { Button } from "@/components/ui/button";
import { CatalogControls } from "@/components/ui/catalog-controls";
import { apiClient } from "@/shared/api-client";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import type { PlotSearchResult } from "@/shared/types/search";

export function PlotDetective({ onTitle, visible = true }: { onTitle: () => void; visible?: boolean }) {
  const selected = useSearchFilterStore((s) => s.hasCustomizedSources ? s.selectedSources : null);
  const disabled = useSourcePreferencesStore((s) => s.disabledSources);
  const [clues, setClues] = useState("");
  const [storedResult, setResult] = useState<PlotSearchResult | null>(null);
  const [responseScope, setResponseScope] = useState("");
  const hideNsfw = useSettingsStore(s => s.hideNsfw);
  const showNonExplicit = useSettingsStore(s => s.showNonExplicit);
  const scopeKey = JSON.stringify([selected, disabled, hideNsfw, showNonExplicit]);
  const result = responseScope === scopeKey ? storedResult : null;
  const filter = useDealbreakers();
  const results = filter(result?.ok ? result.candidates.filter(candidate => candidate.hit) : [], (item) => item.hit?.manga);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const canSubmit = Boolean(clues.trim()) && selected?.length !== 0 && !busy;

  useEffect(() => () => request.current?.abort(), [scopeKey]);
  useEffect(() => {
    if (!visible) request.current?.abort();
  }, [visible]);

  async function submit() {
    if (!canSubmit) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setResponseScope(scopeKey);
    setResult(null);
    try {
      const scope = selected ? { sourceIds: selected } : { disabledSourceIds: disabled };
      const data = await apiClient.searchPlot(clues.trim(), scope, controller.signal);
      if (!controller.signal.aborted) setResult(data);
    } catch {
      if (!controller.signal.aborted) setResult({ ok: false, fallback: true });
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }

  return (
    <>
      <CatalogControls label="Cari dari petunjuk cerita" className="space-y-3 p-3 sm:p-4">
        <label htmlFor="plot-clues" className="block text-sm font-bold text-text-primary">
          Ingat bagian tertentu dari komiknya?
        </label>
        <p className="text-xs leading-relaxed text-text-secondary">Untuk mencari satu judul yang pernah kamu baca. Ceritakan nama tokoh, tempat, kejadian, atau potongan judul yang kamu ingat.</p>
        <textarea
          id="plot-clues" ref={input} value={clues} maxLength={1200} rows={3}
          placeholder="Contoh: ketua OSIS yang berpindah ke dunia lain bersama teman sekolahnya."
          className="block w-full resize-y rounded-sm border border-ink-hairline bg-surface-raised p-3 text-base text-text-primary placeholder:text-text-muted focus-visible:outline-2 focus-visible:outline-accent"
          onChange={(event) => {
            request.current?.abort();
            setClues(event.target.value);
            setBusy(false);
            setResult(null);
          }}
        />
        <Button type="button" variant="primary" disabled={!canSubmit} loading={busy} onClick={submit}>
          Cari kemungkinan judul
        </Button>
        {selected?.length === 0 && (
          <Button type="button" variant="outline" onClick={() =>
            useSearchFilterStore.setState({ hasCustomizedSources: false, selectedSources: null })}>
            Gunakan semua sumber aktif
          </Button>
        )}
      </CatalogControls>
      {busy && <p role="status" className="text-sm text-text-secondary">Mencocokkan petunjuk dengan komik…</p>}
      {result && !result.ok && (
        <div className="space-y-3">
          <p role="status" className="text-sm text-text-secondary">
            Coba lagi atau tambahkan nama tokoh dan kejadian yang khas.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => input.current?.focus()}>Tambah petunjuk</Button>
            <Button variant="outline" onClick={submit}>Coba lagi</Button>
            <Button variant="outline" onClick={onTitle}>Cari judul langsung</Button>
          </div>
        </div>
      )}
      {result?.ok && (
        <section aria-label="Tebakan judul" className="space-y-4">
          <h2 role="status" className="text-sm font-bold text-text-primary">{results.items.length} kemungkinan judul</h2>
          {results.items.length === 0 && <p className="text-sm text-text-secondary">Belum ada kandidat dari sumber yang dipilih. Tambahkan petunjuk yang lebih khas.</p>}
          {results.notice}
          <ol className="divide-y divide-ink-hairline">
            {results.items.map((item) => {
              const { title, aliases, reason, hit, evidence } = item;
              if (!hit) return null;
              const summary = (
                <div key={hit?.manga.id ?? title} className="space-y-2">
                  <MangaCard variant="list" manga={hit.manga} sourceId={hit.sourceId}
                    allowDetailFetch={false} explicitSearchSourceIds={selected ?? undefined} />
                  <p className="text-sm text-text-secondary">
                    <span className="font-bold">{evidence === "catalog" ? "Ada petunjuk yang cocok" : "Ceritanya belum bisa dipastikan"}</span>{evidence === "catalog" && reason && " · " + reason}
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
