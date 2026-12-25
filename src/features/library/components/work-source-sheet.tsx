"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowSquareOut, CheckCircle, SplitHorizontal, Stack } from "@phosphor-icons/react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/shared/utils/cn";

export interface WorkSourceOption {
  sourceId: string;
  mangaId: string;
  sourceName: string;
  chapterLabel?: string;
  progressPercent?: number;
  href: string;
  isPrimary: boolean;
}

export interface WorkSourceSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  sources: WorkSourceOption[];
  onSetPrimary: (source: WorkSourceOption) => void;
  onSplitSource?: (source: WorkSourceOption) => void;
}

export function WorkSourceSheet({
  open,
  onOpenChange,
  title,
  sources,
  onSetPrimary,
  onSplitSource,
}: WorkSourceSheetProps) {
  const canSplit = sources.length > 1 && Boolean(onSplitSource);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" overlayClassName="work-identity-sheet-overlay" className="work-identity-sheet mx-auto max-w-xl rounded-t-2xl px-4 pt-5 sm:px-6">
        <SheetHeader className="text-left pr-8">
          <SheetTitle className="flex items-center gap-2 text-base font-bold text-text-primary">
            <Stack size={18} weight="duotone" className="text-accent shrink-0" />
            <span className="truncate">Kelola Sumber · {title}</span>
          </SheetTitle>
          <SheetDescription className="text-xs text-text-muted">
            Pilih sumber utama untuk melanjutkan baca, buka detail sumber, atau pisahkan sumber jika serinya berbeda.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 max-h-80 space-y-2.5 overflow-y-auto pr-1">
          {sources.map((src) => (
            <div
              key={`${src.sourceId}::${src.mangaId}`}
              className={cn(
                "flex flex-col gap-2.5 rounded-xl border p-3 transition-colors",
                src.isPrimary
                  ? "border-accent/50 bg-accent-muted/30"
                  : "border-border-subtle bg-surface-raised"
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold text-text-primary">
                      {src.sourceName}
                    </span>
                    {src.isPrimary && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-1.5 py-0.5 text-xs font-semibold text-accent">
                        <CheckCircle size={12} weight="fill" />
                        Sumber utama
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-text-muted">
                    {src.chapterLabel || "Belum ada progres baca"}
                    {typeof src.progressPercent === "number" && src.progressPercent > 0
                      ? ` · ${src.progressPercent}%`
                      : ""}
                  </p>
                </div>

                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="min-h-11 shrink-0 rounded-lg px-3 text-xs font-semibold"
                >
                  <Link href={src.href} prefetch={false} onClick={() => onOpenChange(false)}>
                    <span>Buka</span>
                    <ArrowSquareOut size={14} className="ml-1" />
                  </Link>
                </Button>
              </div>

              {(!src.isPrimary || canSplit) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!src.isPrimary && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="min-h-11 rounded-lg px-3 text-xs font-semibold"
                      onClick={() => onSetPrimary(src)}
                    >
                      <CheckCircle size={14} className="mr-1.5" />
                      Jadikan sumber utama
                    </Button>
                  )}
                  {canSplit && onSplitSource && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 rounded-lg px-3 text-xs font-semibold text-status-error-fg hover:bg-status-error-bg/40"
                      onClick={() => onSplitSource(src)}
                    >
                      <SplitHorizontal size={14} className="mr-1.5" />
                      Pisahkan sumber
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
