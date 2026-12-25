import type { MangaItem, ReaderRadar, SourceErrorCode } from "@/shared/sources/source-types";
import type { CanonicalSearchResult } from "@/shared/lib/canonical-search";

export interface SearchHit {
  sourceId: string;
  match?: { matched: string[]; missing: string[]; partial: boolean };
  manga: MangaItem & { canonicalId?: string; vibeTags?: string[]; readerRadar?: ReaderRadar };
}

export interface SearchScope {
  sourceIds?: string[];
  disabledSourceIds?: string[];
}

export type VibeSearchResult =
  | { ok: true; fallback: false; items: SearchHit[]; method?: "catalog" | "assisted" }
  | { ok: false; fallback: true };

export type AliasTrigger = "empty" | "explicit";
export type AliasSearchResult =
  | { ok: true; items: SearchHit[]; partial: boolean; resolvedTitles: string[] }
  | { ok: false; fallback: true };

export interface PlotCandidate {
  title: string;
  aliases: string[];
  confidence: number;
  reason?: string;
  hit: SearchHit | null;
  partial: boolean;
  evidence?: "catalog" | "title-only";
}

export type PlotSearchResult =
  | { ok: true; candidates: PlotCandidate[]; method?: "catalog" | "assisted"; needsClue?: boolean }
  | { ok: false; fallback: true };

export interface GlobalSearchResponse {
  resultsBySource: Record<string, {
    results: MangaItem[];
    hasNextPage?: boolean;
    partial?: boolean;
    error?: string;
    errorCode?: SourceErrorCode;
  }>;
  canonicalResults?: CanonicalSearchResult[];
}
