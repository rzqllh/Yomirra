"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Compass } from "@phosphor-icons/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import { getMangaDetailHref } from "@/shared/lib/routes";
import {
  eligibleCanonicalBindings,
  getObservedHealthLabel,
  isCanonicalBindingAvailable,
  prioritizeCanonicalBindings,
} from "@/shared/lib/work-resolution";
import { useSettingsStore } from "@/shared/store/settings-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSourceHealthStore } from "@/shared/store/source-health-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { rankQualityRefs, type QualitySort } from "@/shared/lib/source-quality";
import { SourceQualitySort } from "./source-quality-sort";
import { useSourceQualityStore } from "@/shared/store/source-quality-store";

export {
  eligibleCanonicalBindings,
  isCanonicalBindingAvailable,
  prioritizeCanonicalBindings,
};

interface CanonicalSourceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  sourceBindings: SourceBinding[];
  returnTo?: string;
}

export function CanonicalSourceDialog({
  open,
  onOpenChange,
  title,
  sourceBindings,
  returnTo,
}: CanonicalSourceDialogProps) {
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const healthBySource = useSourceHealthStore((state) => state.healthBySource);
  const historyItems = useHistoryStore((state) => state.items);
  const qualityEvidence=useSourceQualityStore(state=>state.evidence);
  const shared=useSourceQualityStore(state=>state.shared);
  const [qualitySort,setQualitySort]=React.useState<QualitySort>("quality");
  const preferences=useSettingsStore(state=>state.perTitleSourcePreferences);
  const languages=useSettingsStore(state=>state.preferredLanguages);
  const availableBindings = React.useMemo(
    () => eligibleCanonicalBindings(sourceBindings, disabledSources, hideNsfw),
    [sourceBindings, disabledSources, hideNsfw]
  );
  const lastUsedSourceId = React.useMemo(() => {
    const refs = new Set(availableBindings.map((binding) => JSON.stringify([binding.sourceId, binding.mangaId])));
    let latest = 0;
    let sourceId: string | null = null;
    for (const item of Object.values(historyItems)) {
      if (item.readAt > latest && refs.has(JSON.stringify([item.sourceId, item.mangaId]))) {
        latest = item.readAt;
        sourceId = item.sourceId;
      }
    }
    return sourceId;
  }, [availableBindings, historyItems]);
  const sortedBindings = React.useMemo(
    () => prioritizeCanonicalBindings(availableBindings, lastUsedSourceId, healthBySource),
    [availableBindings, lastUsedSourceId, healthBySource]
  );

  const choices=new Set(availableBindings.map(b=>preferences[b.sourceId+"::"+b.mangaId]).filter(Boolean));
  const preferred=choices.size===1?[...choices][0]:undefined;
  const ranked=rankQualityRefs(sortedBindings,qualityEvidence,{preferred,languages,shared,sort:qualitySort});

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Compass size={20} weight="regular" className="text-accent" />
            Pilih sumber
          </DialogTitle>
          <DialogDescription>
            {title} tercatat di {availableBindings.length} sumber. Pilih sumber untuk membuka detail.
          </DialogDescription>
        </DialogHeader>

        <SourceQualitySort value={qualitySort} onChange={setQualitySort}/>
        <div className="flex flex-col gap-2">
          {sortedBindings.length === 0 && <p role="status" className="text-sm text-text-secondary">Belum ada sumber yang dapat dibuka. Periksa pilihan sumber atau cari judul lainnya.</p>}
          {ranked.map(({ref:binding,quality,scope}) => {
            const source = getSourceMetadata(binding.sourceId);
            return (
              <Link
                key={`${binding.sourceId}::${binding.mangaId}`}
                href={getMangaDetailHref(binding.sourceId, binding.mangaId, returnTo)}
                onClick={() => onOpenChange(false)}
                className="flex min-h-14 items-center justify-between gap-3 rounded-md border border-border-subtle bg-surface-raised px-4 py-3 text-left transition-colors hover:border-border-default hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-text-primary">
                    {source?.name ?? binding.sourceId}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-text-muted">
                    {[binding.language, binding.latestChapter, getObservedHealthLabel(healthBySource[binding.sourceId], Date.now())].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-0.5 text-xs text-text-muted">{quality.score===null?"Kualitas sumber: Belum cukup data":`Kualitas sumber ${quality.score}/100 · bukti ${quality.coverage}% · ${scope==="title"?"judul":scope==="monitor"?"monitor":"perangkat"}`}</p>
                  {binding.sourceId === preferred && <p className="mt-0.5 text-xs text-text-muted">Sumber utama</p>}
                  {binding.sourceId === lastUsedSourceId && (
                    <p className="mt-0.5 text-xs text-text-muted">Terakhir dibaca</p>
                  )}
                </div>
                <ArrowRight size={16} weight="regular" className="shrink-0 text-text-muted" />
              </Link>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
