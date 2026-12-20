"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/shared/api-client";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { beginNavigationIntent, NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { matchMirrorChapter, mirrorNumber } from "@/shared/lib/reader/mirror-switcher";
import { getReaderHref } from "@/shared/lib/routes";
import { isCanonicalBindingAvailable, isWorkContentVisible } from "@/shared/lib/work-resolution";
import { sourceReadScope } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import type { CanonicalMirror, Chapter, MangaDetail } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

export function useReaderMirrors(
  sourceId: string, detail: MangaDetail, current: Chapter | undefined, returnTo: string | undefined,
) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const disabled = useSourcePreferencesStore(state => state.disabledSources);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const scope = useSettingsStore(sourceReadScope);
  const { status, ids } = useNsfwSourceIds(Boolean(detail?.mirrors?.length && hideNsfw));
  const mirrors = detail?.mirrors?.filter(mirror => detail.canonicalId && mirror.canonicalId === detail.canonicalId &&
    mirror.sourceId !== sourceId &&
    isCanonicalBindingAvailable({ sourceId: mirror.sourceId, mangaId: mirror.sourceSlug }, disabled) &&
    isWorkContentVisible({ sourceId: mirror.sourceId, hideNsfw, nsfwStatus: status, nsfwSourceIds: ids }));
  const number = mirrorNumber(current);
  const available = !!mirrors?.length && current && !current.isLocked && number;
  const close = useCallback(() => setTrigger(null), []);
  const open = () => setTrigger(document.activeElement instanceof HTMLElement ? document.activeElement : document.body);
  return {
    open: available ? open : undefined,
    dialog: available && trigger ? (
      <ReaderMirrorDialog key={JSON.stringify([scope, sourceId, current.mangaId, current.id, detail.canonicalId,
        mirrors.map(m => [m.sourceId, m.sourceSlug])])}
        current={current} number={number.number} mirrors={mirrors} scope={scope} returnTo={returnTo}
        trigger={trigger} close={close} />
    ) : null,
  };
}

function ReaderMirrorDialog({ current, number, mirrors, scope, returnTo, trigger, close }: {
  current: Chapter; number: number; mirrors: CanonicalMirror[]; scope: string; returnTo?: string;
  trigger: HTMLElement; close: () => void;
}) {
  const router = useRouter();
  const request = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const cancel = useCallback(() => {
    request.current?.abort();
    close();
  }, [close]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener(NAVIGATION_INTENT_EVENT, cancel);
    window.addEventListener("popstate", cancel);
    window.addEventListener("pagehide", cancel);
    return () => {
      request.current?.abort();
      window.removeEventListener(NAVIGATION_INTENT_EVENT, cancel);
      window.removeEventListener("popstate", cancel);
      window.removeEventListener("pagehide", cancel);
    };
  }, [cancel]);

  async function select({ sourceId, sourceSlug }: CanonicalMirror) {
    if (typeof window === "undefined" || request.current) return;
    const original = window.location.href;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const chapters = await apiClient.getChapters(sourceId, sourceSlug, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (controller.signal.aborted || window.location.href !== original ||
          sourceReadScope(useSettingsStore.getState()) !== scope ||
          !isCanonicalBindingAvailable({ sourceId, mangaId: sourceSlug }, useSourcePreferencesStore.getState().disabledSources)) return;
      const match = matchMirrorChapter(current, sourceSlug, chapters);
      if (!match) {
        setError("Chapter yang sesuai belum tersedia. Pilih sumber lain atau tutup untuk tetap di sini.");
        return;
      }
      const href = getReaderHref(sourceId, sourceSlug, match.chapter.id, returnTo);
      if (!beginNavigationIntent(href, "replace")) return;
      if (match.approximate) toast.warning(`Chapter ${number} tidak tersedia. Membuka chapter ${match.number}.`);
      router.replace(href);
    } catch {
      if (!controller.signal.aborted) setError("Daftar chapter gagal dimuat. Pilih sumber untuk mencoba lagi.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) cancel(); }}>
      <DialogContent aria-modal="true" onCloseAutoFocus={event => {
        event.preventDefault();
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      }}>
        <DialogTitle className="pr-10">Pindah sumber</DialogTitle>
        <DialogDescription>Jika chapter {number} tidak tersedia, pembaca akan membuka chapter sebelumnya yang paling dekat.</DialogDescription>
        <div className="flex flex-col gap-2" aria-busy={loading}>
          {mirrors.map(mirror => (
            <Button key={mirror.sourceId + ":" + mirror.sourceSlug} variant="outline" disabled={loading}
              className="min-h-11 focus-visible:ring-2 focus-visible:ring-accent" onClick={() => void select(mirror)}>
              {getSourceMetadata(mirror.sourceId)?.name ?? mirror.sourceId}
              {mirror.language && <span className="text-xs">({mirror.language})</span>}
            </Button>
          ))}
        </div>
        {loading && <p role="status" className="text-sm">Mencari chapter…</p>}
        {error && <p role="alert" className="text-sm">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
