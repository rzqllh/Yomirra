"use client";

import * as React from "react";
import { GitMerge } from "@phosphor-icons/react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";

export interface WorkMergeTargetOption {
  groupKey: string;
  title: string;
  sourceLabel: string;
  blockedReason?: string;
}

export interface WorkMergeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceTitle: string;
  targets: WorkMergeTargetOption[];
  onConfirmMerge: (targetGroupKey: string) => void;
}

export function WorkMergeSheet({
  open,
  onOpenChange,
  sourceTitle,
  targets,
  onConfirmMerge,
}: WorkMergeSheetProps) {
  const [query, setQuery] = React.useState("");

  React.useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q)
    );
  }, [targets, query]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="mx-auto max-w-xl rounded-t-2xl px-4 pb-6 pt-5 sm:px-6">
        <SheetHeader className="text-left pr-8">
          <SheetTitle className="flex items-center gap-2 text-base font-bold text-text-primary">
            <GitMerge size={18} weight="duotone" className="text-accent shrink-0" />
            <span className="truncate">Gabungkan &ldquo;{sourceTitle}&rdquo;</span>
          </SheetTitle>
          <SheetDescription className="text-xs text-text-muted">
            Pilih judul tujuan untuk digabungkan dalam satu kartu tanpa menghapus data sumber aslinya.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-3">
          <SearchInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            placeholder="Cari judul target di Library..."
          />
        </div>

        <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1">
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-xs text-text-muted">
              Tidak ada judul lain yang cocok untuk digabungkan.
            </p>
          ) : (
            filtered.map((target) => (
              <div
                key={target.groupKey}
                className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-raised p-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-text-primary">
                    {target.title}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {target.blockedReason || target.sourceLabel}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="accent"
                  disabled={Boolean(target.blockedReason)}
                  className="min-h-11 shrink-0 rounded-lg px-3 text-xs font-bold"
                  onClick={() => {
                    onConfirmMerge(target.groupKey);
                    onOpenChange(false);
                  }}
                >
                  Gabungkan
                </Button>
              </div>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
