"use client";

import * as React from "react";
import { GitMerge, Prohibit, Sparkle, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import type { DuplicateReviewSuggestion } from "@/shared/lib/library-deduplication";
import { getSourceDisplayName } from "@/shared/sources/source-registry";

export interface DuplicateReviewBannerProps {
  suggestions: readonly DuplicateReviewSuggestion[];
  onMerge: (suggestion: DuplicateReviewSuggestion) => void;
  onMarkNotSame: (suggestion: DuplicateReviewSuggestion) => void;
  onDismiss: (suggestion: DuplicateReviewSuggestion) => void;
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

export function DuplicateReviewBanner({
  suggestions,
  onMerge,
  onMarkNotSame,
  onDismiss,
}: DuplicateReviewBannerProps) {
  if (suggestions.length === 0) return null;
  const active = suggestions[0];

  return (
    <section
      aria-label="Saran penggabungan judul duplikat"
      className="rounded-xl border border-accent/35 bg-surface-raised p-3.5 shadow-2xs sm:p-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-2 py-0.5 text-2xs font-bold text-accent">
              <Sparkle size={12} weight="fill" />
              {REASON_LABELS[active.reason]}
            </span>
            {suggestions.length > 1 && (
              <span className="text-2xs font-medium text-text-muted">
                +{suggestions.length - 1} saran lainnya
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm font-semibold text-text-primary leading-snug">
            <span>{active.left.title}</span>{" "}
            <span className="text-text-muted font-normal">({formatSourceList(active.left.sourceBindings)})</span>{" "}
            <span className="text-text-muted font-normal">dan</span>{" "}
            <span>{active.right.title}</span>{" "}
            <span className="text-text-muted font-normal">({formatSourceList(active.right.sourceBindings)})</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="accent"
            className="min-h-11 rounded-lg px-3 text-xs font-bold"
            onClick={() => onMerge(active)}
          >
            <GitMerge size={14} className="mr-1.5" />
            Tinjau &amp; Gabungkan
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11 rounded-lg px-3 text-xs font-semibold"
            onClick={() => onMarkNotSame(active)}
          >
            <Prohibit size={14} className="mr-1.5" />
            Bukan seri yang sama
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="min-h-11 rounded-lg px-2.5 text-xs font-semibold text-text-muted"
            onClick={() => onDismiss(active)}
          >
            <X size={14} className="mr-1" />
            Lewati
          </Button>
        </div>
      </div>
    </section>
  );
}
