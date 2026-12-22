"use client";

import * as React from "react";
import { X } from "@phosphor-icons/react";
import { SearchInput } from "@/components/ui/search-input";
import {
  parseSearchExpression,
  suggestSearchTags,
  type SearchTagCategory,
} from "@/shared/lib/search-intelligence";
import type { MergedFilterList } from "@/shared/utils/filter-helpers";

interface SearchTagInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: React.FormEvent) => void;
  onClear: () => void;
  filters: MergedFilterList;
}

const CATEGORY_LABELS: Record<SearchTagCategory, string> = {
  genre: "Genre",
  format: "Format",
  status: "Status",
};

export function SearchTagInput({
  value,
  onChange,
  onSubmit,
  onClear,
  filters,
}: SearchTagInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const handleFocusRequest = (event: Event) => {
      const customEvent = event as CustomEvent<{ query?: string }>;
      if (typeof customEvent.detail?.query === "string" && customEvent.detail.query) {
        onChange(customEvent.detail.query);
      }
      requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener("focus-search-input", handleFocusRequest);
    return () => window.removeEventListener("focus-search-input", handleFocusRequest);
  }, [onChange]);

  const parsed = React.useMemo(
    () => parseSearchExpression(value, filters),
    [value, filters]
  );
  const fragment = React.useMemo(() => {
    const match = value.match(/(?:^|\s)#([^\s#]*)$/u);
    return match?.[1] ?? null;
  }, [value]);
  const suggestions = React.useMemo(
    () => (fragment === null ? [] : suggestSearchTags(fragment, filters, 6)),
    [fragment, filters]
  );

  const chooseSuggestion = (tagId: string) => {
    const hashIndex = value.lastIndexOf("#");
    if (hashIndex < 0) return;
    const next = `${value.slice(0, hashIndex)}#${tagId} `;
    onChange(next.replace(/\s{2,}/g, " "));
  };

  const removeTag = (raw: string) => {
    onChange(
      value
        .replace(raw, " ")
        .replace(/\s{2,}/g, " ")
        .trimStart()
    );
  };

  return (
    <div className="relative flex-1 min-w-0">
      <SearchInput
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onSubmitAction={onSubmit}
        placeholder="Cari komik, kreator, #tag…"
        containerClassName="min-h-11"
        onClear={onClear}
        autoComplete="off"
        aria-label="Cari komik"
      />

      {parsed.tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Tag pencarian aktif">
          {parsed.tags.map((tag) => {
            const isExclude = tag.operator === "exclude";
            return (
              <button
                key={`${tag.operator ?? "include"}:${tag.category}:${tag.id}`}
                type="button"
                onClick={() => removeTag(tag.raw)}
                className={`ink-chip ink-chip-compact min-h-8 ${
                  isExclude
                    ? "border-danger-border bg-danger-paper text-danger-text"
                    : "bg-accent-dim text-accent"
                }`}
                aria-label={`Hapus tag ${isExclude ? "pengecualian " : ""}${tag.label}`}
              >
                <span>{isExclude ? `-${tag.label}` : tag.label}</span>
                <X size={11} weight="bold" />
              </button>
            );
          })}
        </div>
      )}

      {fragment !== null && (
        <div className="speech-dropdown absolute left-0 right-0 top-12 z-50">
          {suggestions.length > 0 ? (
            <div className="p-1.5">
              {suggestions.map((suggestion) => (
                <button
                  key={`${suggestion.category}:${suggestion.id}`}
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseSuggestion(suggestion.id)}
                  className="flex w-full items-center justify-between rounded-sm px-3 py-2 text-left transition-colors hover:bg-surface-hover"
                >
                  <span className="text-sm font-bold text-text-primary">
                    #{suggestion.id}
                  </span>
                  <span className="ink-caption ink-caption-sm">
                    {CATEGORY_LABELS[suggestion.category]}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="px-3 py-2.5 text-xs font-medium text-text-muted">
              Tag belum dikenali.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
