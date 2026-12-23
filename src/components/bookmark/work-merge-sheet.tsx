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
import { useMergeComparison } from "./duplicate-review-banner";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";

export interface WorkMergeTargetOption {
  groupKey: string;
  title: string;
  sourceLabel: string;
  blockedReason?: string;
  sourceBindings?: readonly CanonicalSourceIdentity[];
}

export interface WorkMergeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceTitle: string;
  targets: WorkMergeTargetOption[];
  origin?: readonly CanonicalSourceIdentity[];
  onConfirmMerge: (targetGroupKey: string, primary?: CanonicalSourceIdentity) => void;
}

export function WorkMergeSheet({
  open,
  onOpenChange,
  sourceTitle,
  targets,
  origin,
  onConfirmMerge,
}: WorkMergeSheetProps) {
  const comparison = useMergeComparison();
  const [targetKey, setTargetKey] = React.useState("");
  const [selection, setSelection] = React.useState<string>();
  const target = targets.find(entry => entry.groupKey === targetKey);
  const choices = new Map([...(origin ?? []), ...(target?.sourceBindings ?? [])].map(ref => [canonicalSourceKey(ref.sourceId, ref.mangaId), ref]));
  const recommendation = comparison.recommend([...choices.keys()]);
  const primary = choices.get(selection ?? recommendation);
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
      <SheetContent side="bottom" overlayClassName="work-identity-sheet-overlay" className="work-identity-sheet mx-auto max-w-xl rounded-t-2xl px-4 pt-5 sm:px-6">
        <SheetHeader className="text-left pr-8">
          <SheetTitle className="flex items-center gap-2 text-base font-bold text-text-primary">
            <GitMerge size={18} weight="duotone" className="text-accent shrink-0" />
            <span className="truncate">Gabungkan &ldquo;{sourceTitle}&rdquo;</span>
          </SheetTitle>
          <SheetDescription className="text-xs text-text-muted">
            {target ? "Gabungkan dengan “" + target.title + "”. Riwayat tiap sumber tetap tersimpan." :
              "Pilih judul lain untuk digabungkan menjadi satu kartu. Data dari sumber asal tetap tersimpan."}
          </SheetDescription>
        </SheetHeader>

        {target ? <fieldset className="merge-source-options space-y-2 overflow-y-auto">
          <legend className="font-bold">Pilih sumber utama</legend>
          {[...choices].map(([key, ref]) => <label key={key} className="flex items-center gap-3 rounded-lg border p-3">
            <input type="radio" name="primary" checked={primary === ref} onChange={() => setSelection(key)} />
            <span>{getSourceDisplayName(ref.sourceId) || ref.sourceId}
              <span className="block text-xs">{comparison.describe(key)}</span>
              {key === recommendation && <span className="block text-xs text-accent">Disarankan · Terakhir dibaca</span>}
            </span>
          </label>)}
          <div className="flex gap-3">
            <Button variant="outline" onClick={() => { setTargetKey(""); setSelection(undefined); }}>Kembali</Button>
            <Button disabled={!primary || !!target.blockedReason} onClick={() => {
              if (!primary) return;
              onConfirmMerge(target.groupKey, primary);
              onOpenChange(false);
            }}>Gabungkan</Button>
          </div>
        </fieldset> : <>
        <div className="mt-3">
          <SearchInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            placeholder="Cari judul di Library…"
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
                    if (origin && target.sourceBindings) {setTargetKey(target.groupKey); return;}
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
        </>}
      </SheetContent>
    </Sheet>
  );
}
