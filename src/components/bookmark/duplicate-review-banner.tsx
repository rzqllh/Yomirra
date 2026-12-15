"use client";

import * as React from "react";
import { CaretLeft, CaretRight, CheckCircle, GitMerge, Prohibit, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import type { DuplicateReviewSuggestion } from "@/shared/lib/library-deduplication";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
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

export function DuplicateReviewBanner({
  suggestions,
  onMerge,
  onMarkNotSame,
}: DuplicateReviewBannerProps) {
  const [sessionSkippedKeys, setSessionSkippedKeys] = React.useState<Set<string>>(() => new Set());
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [reviewTarget, setReviewTarget] = React.useState<DuplicateReviewSuggestion | null>(null);
  const [selectedPrimaryKey, setSelectedPrimaryKey] = React.useState<string>("");

  const visibleSuggestions = React.useMemo(
    () => suggestions.filter((item) => !sessionSkippedKeys.has(item.pairKey)),
    [suggestions, sessionSkippedKeys]
  );

  if (visibleSuggestions.length === 0) return null;

  const safeIndex = Math.min(activeIndex, visibleSuggestions.length - 1);
  const active = visibleSuggestions[safeIndex];
  const candidateOptions = reviewTarget ? getCandidateOptions(reviewTarget) : [];
  const selectedPrimary =
    candidateOptions.find((option) => option.key === selectedPrimaryKey)?.ref ??
    candidateOptions[0]?.ref;

  const openReviewDialog = (suggestion: DuplicateReviewSuggestion) => {
    const firstOption = getCandidateOptions(suggestion)[0];
    setSelectedPrimaryKey(firstOption?.key ?? "");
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
        className="rounded-xl border border-accent/35 bg-surface-raised p-3.5 shadow-2xs sm:p-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-2 py-0.5 text-2xs font-bold text-accent">
                {REASON_LABELS[active.reason]}
              </span>
              {visibleSuggestions.length > 1 && (
                <div className="inline-flex items-center gap-1">
                  <span
                    className="text-2xs font-semibold tabular-nums text-text-secondary"
                    aria-live="polite"
                  >
                    {safeIndex + 1} / {visibleSuggestions.length}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-11 rounded-lg px-2 text-xs font-semibold"
                    aria-label="Saran sebelumnya"
                    disabled={safeIndex === 0}
                    onClick={() => setActiveIndex(Math.max(0, safeIndex - 1))}
                  >
                    <CaretLeft size={14} aria-hidden="true" />
                    <span className="sr-only sm:not-sr-only sm:ml-0.5">Sebelumnya</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-11 rounded-lg px-2 text-xs font-semibold"
                    aria-label="Saran berikutnya"
                    disabled={safeIndex >= visibleSuggestions.length - 1}
                    onClick={() =>
                      setActiveIndex(Math.min(visibleSuggestions.length - 1, safeIndex + 1))
                    }
                  >
                    <span className="sr-only sm:not-sr-only sm:mr-0.5">Berikutnya</span>
                    <CaretRight size={14} aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
            <p className="text-xs sm:text-sm font-semibold text-text-primary leading-snug">
              <span>{active.left.title}</span>{" "}
              <span className="text-text-secondary font-normal">({formatSourceList(active.left.sourceBindings)})</span>{" "}
              <span className="text-text-secondary font-normal">dan</span>{" "}
              <span>{active.right.title}</span>{" "}
              <span className="text-text-secondary font-normal">({formatSourceList(active.right.sourceBindings)})</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              variant="accent"
              className="min-h-11 rounded-lg px-3 text-xs font-bold"
              onClick={() => openReviewDialog(active)}
            >
              <GitMerge size={14} className="mr-1.5" aria-hidden="true" />
              Tinjau
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11 rounded-lg px-3 text-xs font-semibold"
              onClick={() => onMarkNotSame(active)}
            >
              <Prohibit size={14} className="mr-1.5" aria-hidden="true" />
              Bukan seri yang sama
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11 rounded-lg px-2.5 text-xs font-semibold text-text-secondary"
              onClick={() => handleSessionSkip(active)}
            >
              <X size={14} className="mr-1" aria-hidden="true" />
              Lewati
            </Button>
          </div>
        </div>
      </section>

      <Dialog
        open={Boolean(reviewTarget)}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Tinjau penggabungan judul</DialogTitle>
            <DialogDescription>
              Kedua judul ini terlihat berasal dari seri yang sama. Pilih sumber utama sebelum menggabungkannya tanpa menghapus riwayat sumber lain.
            </DialogDescription>
          </DialogHeader>

          {reviewTarget && (
            <div
              role="radiogroup"
              aria-label="Pilih sumber utama"
              className="space-y-2 py-2"
            >
              {candidateOptions.map((option) => {
                const isSelected = selectedPrimary?.sourceId === option.ref.sourceId &&
                  selectedPrimary?.mangaId === option.ref.mangaId;
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => setSelectedPrimaryKey(option.key)}
                    className={cn(
                      "flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                      isSelected
                        ? "border-accent bg-accent/10 text-text-primary"
                        : "border-border-subtle bg-surface-base text-text-secondary hover:bg-surface-hover"
                    )}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-text-primary">
                        {option.title}
                      </p>
                      <p className="text-xs text-text-secondary">{option.sourceLabel}</p>
                    </div>
                    {isSelected && (
                      <CheckCircle
                        size={18}
                        weight="fill"
                        className="shrink-0 text-accent"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2">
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
              variant="accent"
              className="min-h-11 font-bold"
              onClick={() => {
                if (!reviewTarget) return;
                onMerge(reviewTarget, selectedPrimary);
                setReviewTarget(null);
              }}
            >
              Gabungkan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
