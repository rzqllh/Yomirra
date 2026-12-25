"use client";

import * as React from "react";
import { CaretLeft, CaretRight, GitMerge, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import type { DuplicateReviewSuggestion } from "@/shared/lib/library-deduplication";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import { useHistoryStore } from "@/shared/store/history-store";
import { getRelativeTime } from "@/shared/utils/date";
import { cn } from "@/shared/utils/cn";

export interface DuplicateReviewBannerProps {
  suggestions: readonly DuplicateReviewSuggestion[];
  onMerge: (
    suggestion: DuplicateReviewSuggestion,
    preferredPrimary?: CanonicalSourceIdentity
  ) => void;
  onMarkNotSame: (suggestion: DuplicateReviewSuggestion) => void;
  onDismiss?: (suggestion: DuplicateReviewSuggestion) => void;
}

const REASON_LABELS: Record<DuplicateReviewSuggestion["reason"], string> = {
  "exact-title": "Judul identik",
  "high-similarity": "Judul sangat mirip",
  "corroborated-similarity": "Judul & metadata mirip",
};

function formatSourceList(bindings: DuplicateReviewSuggestion["left"]["sourceBindings"]): string {
  const names = Array.from(new Set(bindings.map((b) => getSourceDisplayName(b.sourceId) || b.sourceId)));
  if (names.length <= 1) return names[0] ?? "Sumber";
  return `${names[0]} (+${names.length - 1})`;
}

interface PrimaryCandidateOption {
  ref: CanonicalSourceIdentity;
  key: string;
  title: string;
  sourceLabel: string;
}

function getCandidateOptions(suggestion: DuplicateReviewSuggestion): PrimaryCandidateOption[] {
  const seen = new Set<string>();
  const options: PrimaryCandidateOption[] = [];
  const entries = [
    ...suggestion.left.sourceBindings.map((ref) => ({ ref, title: suggestion.left.title })),
    ...suggestion.right.sourceBindings.map((ref) => ({ ref, title: suggestion.right.title })),
  ];
  for (const entry of entries) {
    const key = canonicalSourceKey(entry.ref.sourceId, entry.ref.mangaId);
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      ref: entry.ref,
      key,
      title: entry.title,
      sourceLabel: getSourceDisplayName(entry.ref.sourceId) || entry.ref.sourceId,
    });
  }
  return options;
}

export function useMergeComparison() {
  const history = useHistoryStore(state => state.items);
  return React.useMemo(() => {
    const latest = new Map<string, typeof history[string]>();
    for (const entry of Object.values(history ?? {})) {
      const key = canonicalSourceKey(entry.sourceId, entry.mangaId);
      if (!latest.has(key) || entry.readAt > (latest.get(key)?.readAt ?? 0)) latest.set(key, entry);
    }
    const recommend = (keys: string[]) => {
      const ranked = [...new Set(keys)].map(key => ({ key, time: latest.get(key)?.readAt ?? 0 }))
        .filter(item => Number.isFinite(item.time) && item.time > 0).sort((a,b) => b.time - a.time);
      return ranked[0] && ranked[0].time !== ranked[1]?.time ? ranked[0].key : "";
    };
    const describe = (key: string) => {
      const item = latest.get(key);
      if (!item) return "Belum dibaca";
      const label = item.chapterTitle?.trim();
      const chapter = label && label.toLowerCase() !== "chapter" ? label :
        item.chapterNumber != null ? "Chapter " + item.chapterNumber : "Posisi belum tersedia";
      const percent = item.seriesProgressPercent ?? item.progressPercent;
      const date = new Date(item.readAt);
      return [chapter, percent != null && Number.isFinite(percent) && Math.round(percent) + (item.seriesProgressPercent != null ? "% judul" : "% chapter"),
        item.readAt > 0 && Number.isFinite(date.getTime()) && getRelativeTime(date.toISOString())].filter(Boolean).join(" · ");
    };
    return { recommend, describe };
  }, [history]);
}

export function DuplicateReviewBanner({
  suggestions,
  onMerge,
  onMarkNotSame,
}: DuplicateReviewBannerProps) {
  const comparison = useMergeComparison();
  const [sessionSkippedKeys, setSessionSkippedKeys] = React.useState<Set<string>>(() => new Set());
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [reviewTarget, setReviewTarget] = React.useState<DuplicateReviewSuggestion | null>(null);
  const [selectedPrimaryKey, setSelectedPrimaryKey] = React.useState<string>("");
  const reviewButton = React.useRef<HTMLButtonElement>(null);

  const visibleSuggestions = React.useMemo(
    () => suggestions.filter((item) => !sessionSkippedKeys.has(item.pairKey)),
    [suggestions, sessionSkippedKeys]
  );

  if (visibleSuggestions.length === 0) return null;

  const safeIndex = Math.min(activeIndex, visibleSuggestions.length - 1);
  const active = visibleSuggestions[safeIndex];
  const candidateOptions = reviewTarget ? getCandidateOptions(reviewTarget) : [];
  const commonTitle = reviewTarget && reviewTarget.left.title.trim() === reviewTarget.right.title.trim()
    ? reviewTarget.left.title.trim()
    : null;
  const recommended = comparison.recommend(candidateOptions.map(option => option.key));
  const selectedPrimary = candidateOptions.find(option => option.key === selectedPrimaryKey)?.ref;

  const openReviewDialog = (suggestion: DuplicateReviewSuggestion) => {
    setSelectedPrimaryKey(comparison.recommend(getCandidateOptions(suggestion).map(option => option.key)));
    setReviewTarget(suggestion);
  };

  const handleSessionSkip = (suggestion: DuplicateReviewSuggestion) => {
    setSessionSkippedKeys((prev) => {
      const next = new Set(prev);
      next.add(suggestion.pairKey);
      return next;
    });
  };

  return (
    <>
      <section
        aria-label="Saran penggabungan judul duplikat"
        className="rounded-xl border border-border-default bg-surface-raised px-3 pb-3 sm:px-4 sm:pb-4"
      >
        <div className="flex items-center justify-between gap-1">
          <h3 className="text-xs font-bold text-accent">{REASON_LABELS[active.reason]}</h3>
          <div className="flex shrink-0 items-center">
            {visibleSuggestions.length > 1 && (
              <>
                <IconButton
                  type="button"
                  className="border-0 shadow-none"
                  aria-label="Saran sebelumnya"
                  disabled={safeIndex === 0}
                  onClick={() => setActiveIndex(safeIndex - 1)}
                >
                  <CaretLeft aria-hidden="true" />
                </IconButton>
                <span className="text-xs tabular-nums text-text-secondary" aria-live="polite">
                  {safeIndex + 1} / {visibleSuggestions.length}
                </span>
                <IconButton
                  type="button"
                  className="border-0 shadow-none"
                  aria-label="Saran berikutnya"
                  disabled={safeIndex >= visibleSuggestions.length - 1}
                  onClick={() => setActiveIndex(safeIndex + 1)}
                >
                  <CaretRight aria-hidden="true" />
                </IconButton>
              </>
            )}
            <IconButton
              type="button"
              className="border-0 shadow-none"
              aria-label="Lewati"
              title="Lewati untuk sesi ini"
              onClick={() => handleSessionSkip(active)}
            >
              <X aria-hidden="true" />
            </IconButton>
          </div>
        </div>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0 space-y-2 wrap-anywhere" aria-live="polite">
            {active.left.title.trim() === active.right.title.trim() ? (
              <div>
                <p className="text-sm font-bold text-text-primary">{active.left.title}</p>
                <p className="text-xs text-text-secondary">
                  {formatSourceList(active.left.sourceBindings)} · {formatSourceList(active.right.sourceBindings)}
                </p>
              </div>
            ) : (
              [active.left, active.right].map((entry) => (
                <div key={entry.groupKey}>
                  <p className="text-sm font-bold text-text-primary">{entry.title}</p>
                  <p className="text-xs text-text-secondary">{formatSourceList(entry.sourceBindings)}</p>
                </div>
              ))
            )}
          </div>
          <div className="grid shrink-0 grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              className="px-2 text-xs"
              aria-label="Bukan seri yang sama"
              onClick={() => onMarkNotSame(active)}
            >
              Seri berbeda
            </Button>
            <Button
              ref={reviewButton}
              type="button"
              variant="primary"
              className="px-2 text-xs"
              onClick={() => openReviewDialog(active)}
            >
              <GitMerge aria-hidden="true" />
              Tinjau
            </Button>
          </div>
        </div>
      </section>

      <Sheet
        open={Boolean(reviewTarget)}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null);
        }}
      >
        <SheetContent
          side="bottom"
          overlayClassName="work-identity-sheet-overlay"
          className="work-identity-sheet mx-auto max-w-xl rounded-t-2xl px-4 pt-5 sm:px-6"
          onCloseAutoFocus={(event) => {
            if (!reviewButton.current) return;
            event.preventDefault();
            reviewButton.current.focus({ preventScroll: true });
          }}
        >
          <SheetHeader className="text-left">
            <SheetTitle className="pr-10">Gabungkan judul?</SheetTitle>
            <SheetDescription>
              Pilih sumber utama untuk lanjut membaca. Riwayat tiap sumber tetap tersimpan.
            </SheetDescription>
          </SheetHeader>

          {reviewTarget && (
            <div
              role="radiogroup"
              aria-label="Pilih sumber utama"
              className="space-y-2 px-1 py-1"
            >
              {commonTitle && <p className="mb-3 wrap-anywhere text-sm font-bold text-text-primary">{commonTitle}</p>}
              {candidateOptions.map((option) => {
                const isSelected = selectedPrimary?.sourceId === option.ref.sourceId &&
                  selectedPrimary?.mangaId === option.ref.mangaId;
                return (
                  <label
                    key={option.key}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-accent",
                      isSelected
                        ? "border-accent bg-accent/10"
                        : "border-border-default hover:bg-surface-hover"
                    )}
                  >
                    <input
                      type="radio"
                      name="merge-primary"
                      value={option.key}
                      checked={isSelected}
                      onChange={() => setSelectedPrimaryKey(option.key)}
                      className="size-5 shrink-0 accent-accent"
                    />
                    <span className="min-w-0 wrap-anywhere">
                      <span className="block text-sm font-bold text-text-primary">{option.sourceLabel}</span>
                      <span className="block text-xs text-text-secondary">{comparison.describe(option.key)}</span>
                      {recommended === option.key && <span className="block text-xs font-bold text-accent">Disarankan · Terakhir dibaca</span>}
                      {!commonTitle && <span className="block text-xs text-text-secondary">{option.title}</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          <SheetFooter className="grid grid-cols-2 gap-2 px-1 pb-1">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setReviewTarget(null)}
            >
              Batal
            </Button>
            <Button
              type="button"
              variant="primary"
              className="min-h-11 px-2 font-bold"
              disabled={!selectedPrimary}
              onClick={() => {
                if (!reviewTarget) return;
                onMerge(reviewTarget, selectedPrimary);
                setReviewTarget(null);
              }}
            >
              Gabungkan
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
