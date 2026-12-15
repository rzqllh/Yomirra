"use client";

import * as React from "react";
import { Compass, Star, ArrowRight } from "@phosphor-icons/react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useLibraryStore } from "@/shared/store/library-store";
import { canonicalSourceKey, groupVerifiedCatalogEntries, canonicalGroupPreferenceKey, canonicalGroupPreferenceAliases } from "@/shared/lib/canonical-identity";
import { useSettingsStore } from "@/shared/store/settings-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { toast } from "sonner";
import Link from "next/link";
import { cn } from "@/shared/utils/cn";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

interface MangaSourceSelectorProps {
  sourceId: string;
  mangaId: string;
  title: string;
  isTemporaryFallback?: boolean;
}

function getMatchLabel(confidence?: string): string {
  if (confidence === "CONFIRMED") return "Terverifikasi";
  if (confidence === "HIGH_CONFIDENCE") return "Cocok";
  return "Terhubung";
}

export function MangaSourceSelector({
  sourceId,
  mangaId,
  title,
  isTemporaryFallback = false,
}: MangaSourceSelectorProps) {
  const [isOpen, setIsOpen] = React.useState(false);

  const savedItems = useLibraryStore((state) => state.items);
  const libraryItem = useLibraryStore((state) =>
    state.getLibraryItem(sourceId, mangaId) || state.resolveBySourceRef(sourceId, mangaId)
  );
  const verifiedGroup = React.useMemo(() =>
    groupVerifiedCatalogEntries(Object.values(savedItems)).find(group =>
      group.sourceBindings.some(ref =>
        canonicalSourceKey(ref.sourceId, ref.mangaId) === canonicalSourceKey(sourceId, mangaId)
      )
    ),
  [savedItems, sourceId, mangaId]);
  const titleKey = verifiedGroup
    ? canonicalGroupPreferenceKey(verifiedGroup)
    : libraryItem?.id || `${sourceId}::${mangaId}`;
  const preferenceAliases = verifiedGroup
    ? canonicalGroupPreferenceAliases(verifiedGroup)
    : [titleKey];
  const prefs = useSettingsStore((state) => state.perTitleSourcePreferences);
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const explicitNsfwRefs = new Set(Object.values(savedItems)
    .filter(item => item.isNsfw === true)
    .map(item => canonicalSourceKey(item.sourceId, item.mangaId)));
  const perTitlePref = prefs[titleKey] ??
    preferenceAliases.map(key => prefs[key]).find(Boolean);
  const setPerTitleSourcePreference = useSettingsStore((state) => state.setPerTitleSourcePreference);
  const clearPerTitleSourcePreference = useSettingsStore((state) => state.clearPerTitleSourcePreference);
  const disabledSources = useSourcePreferencesStore((state) => state.disabledSources);

  const currentSourceName = getSourceMetadata(sourceId)?.name || "Sumber";
  const isCurrentPreferred = perTitlePref ? perTitlePref === sourceId : false;

  const linkedSources = (libraryItem?.linkedSources || []).filter((linked) => {
    // A heuristic match is not an identity binding and must never become
    // another selectable preferred source without explicit confirmation.
    if (linked.matchConfidence !== "CONFIRMED") return false;
    if (linked.sourceId === sourceId && linked.mangaId === mangaId) return false;
    const source = getSourceMetadata(linked.sourceId);
    if (!source || disabledSources.includes(linked.sourceId)) return false;
    if (hideNsfw && (
      source.isNsfw === true ||
      explicitNsfwRefs.has(canonicalSourceKey(linked.sourceId, linked.mangaId))
    )) return false;
    return (
      source.isEnabled !== false &&
      source.isInstalled !== false &&
      source.status !== "unavailable" &&
      source.status !== "in-fix"
    );
  });

  const handleSetPreferred = (targetSourceId: string) => {
    if (perTitlePref === targetSourceId) {
      clearPerTitleSourcePreference(titleKey);
      toast.success("Pilihan sumber direset ke pengaturan umum");
    } else {
      setPerTitleSourcePreference(titleKey, targetSourceId);
      const targetName = getSourceMetadata(targetSourceId)?.name || "Sumber";
      toast.success(`${targetName} jadi sumber utama untuk ${title}`);
    }
  };

  return (
    <>
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className={cn(
            "inline-flex min-h-11 items-center gap-1.5 px-3 rounded-full text-2xs font-bold tracking-wide backdrop-blur-md border shadow-xs transition-all cursor-pointer select-none active:scale-95",
            isCurrentPreferred
              ? "bg-accent/20 border-accent/40 text-accent"
              : isTemporaryFallback
              ? "bg-status-warning-bg border-semantic-warning/40 text-status-warning-fg"
              : "bg-scrim/60 border-border-glass text-on-cover hover:bg-scrim/80"
          )}
        >
          <Compass size={13} weight="regular" />
          <span>{currentSourceName}</span>
          {isCurrentPreferred && (
            <Star size={12} weight="fill" className="text-accent" />
          )}
          {isTemporaryFallback && (
            <span className="text-3xs bg-status-warning-fg/15 px-1.5 py-0.5 rounded-md uppercase font-black tracking-wider">
              Sementara
            </span>
          )}
        </button>
      </div>

      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <Compass size={20} weight="regular" className="text-accent" />
              <span>Sumber Bacaan</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-text-muted">
              Pilih sumber utama untuk judul ini. Preferensi berlaku untuk semua sumber yang terverifikasi sebagai karya yang sama.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 pt-2">
            {/* Current Active Source */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-surface-raised border border-border-default/60">
              <div className="flex flex-col">
                <span className="text-sm font-bold text-text-primary flex items-center gap-1.5">
                  {currentSourceName}
                  <span className="text-2xs px-2 py-0.5 rounded-md bg-accent/15 text-accent font-semibold border border-accent/20">
                    Sedang Dibuka
                  </span>
                </span>
                <span className="text-2xs text-text-muted mt-0.5">
                  Digunakan untuk membaca judul ini
                </span>
              </div>

              <Button
                size="sm"
                variant={isCurrentPreferred ? "primary" : "outline"}
                onClick={() => handleSetPreferred(sourceId)}
                className="text-xs min-h-11 px-3 rounded-sm gap-1.5"
              >
                <Star size={14} weight={isCurrentPreferred ? "fill" : "regular"} />
                <span>{isCurrentPreferred ? "Pilihan Utama" : "Jadikan Pilihan"}</span>
              </Button>
            </div>

            {/* Linked Alternates */}
            {linkedSources.length > 0 ? (
              <div className="flex flex-col gap-2 mt-2">
                <span className="text-2xs font-bold text-text-muted uppercase tracking-wider px-1">
                  Sumber lain
                </span>

                {linkedSources.map((linked) => {
                  const linkedName = getSourceMetadata(linked.sourceId)?.name || "Sumber lain";
                  const isPref = perTitlePref === linked.sourceId;

                  return (
                    <div
                      key={`${linked.sourceId}::${linked.mangaId}`}
                      className="flex items-center justify-between p-3 rounded-xl bg-surface-base border border-border-subtle hover:border-border-default transition-all"
                    >
                      <div className="flex flex-col">
                        <span className="text-sm font-bold text-text-primary flex items-center gap-1.5">
                          {linkedName}
                          <span className="text-2xs px-1.5 py-0.5 rounded-md bg-surface-raised text-text-muted font-medium border border-border-subtle">
                            {getMatchLabel(linked.matchConfidence)}
                          </span>
                        </span>
                        <Link
                          href={`/manga/${linked.sourceId}/${linked.mangaId}`}
                          className="text-2xs text-accent hover:underline flex items-center gap-1 mt-0.5"
                          onClick={() => setIsOpen(false)}
                        >
                          <span>Buka versi ini</span>
                          <ArrowRight size={10} weight="regular" />
                        </Link>
                      </div>

                      <Button
                        size="sm"
                        variant={isPref ? "primary" : "outline"}
                        onClick={() => handleSetPreferred(linked.sourceId)}
                        className="text-xs min-h-11 px-3 rounded-sm gap-1.5"
                      >
                        <Star size={14} weight={isPref ? "fill" : "regular"} />
                        <span>{isPref ? "Pilihan Utama" : "Jadikan Pilihan"}</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-text-muted px-1 py-2">
                Belum ada sumber lain yang terhubung untuk judul ini.
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
