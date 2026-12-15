import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { classifyContent } from "@/shared/sources/content-policy";
import { getRuntimeSource } from "@/server/lib/sources/runtime-sources";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { decodeProbeImage } from "@/server/lib/sources/health/probe-image";
import { assertSourceAccess, loadSourceDetail } from "@/server/lib/sources/content-access";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { resolveProviderTaxonomy } from "./taxonomy-contract";
import { comicFormat } from "@/shared/lib/metadata-catalog";

// Entries require a reviewed, field-specific publication evidence reference.
// Provider discovery or an available adapter does not confer publication rights.
const facetClearance = new Map<string, { reference: string; fields: readonly ("genre" | "format" | "status")[] }>();

export interface AttestReadableChapterOptions {
  /**
   * Permitted ONLY when the work was already corroborated as safe (e.g. offline canonical
   * safe classification during cohort build, or renewing an already-verified readable-only-v1
   * snapshot) and live upstream detail has no NSFW rating or sensitive genre tags.
   */
  allowUnratedWhenSafeVerified?: boolean;
}

export async function attestReadableChapter(
  target: { sourceId: string; mangaId: string; chapterId: string },
  signal: AbortSignal,
  attestOptions?: AttestReadableChapterOptions,
) {
  const { sourceId, mangaId, chapterId } = target;
  const source = await getRuntimeSource(sourceId);
  if (!source || source.isNsfw || source.isDynamic || !isDiscoverySourceSystemEligible(source)) return null;
  const adapter = await sourceManager.getSource(sourceId);
  const options = { hideNsfw: true };
  assertSourceAccess(adapter, options);
  signal.throwIfAborted();
  const detail = await loadSourceDetail(adapter, mangaId, options);
  const classification = classifyContent(detail);
  const contentOk = classification === "SAFE" ||
    (attestOptions?.allowUnratedWhenSafeVerified === true && classification === "UNKNOWN");
  if (detail.id !== mangaId || !contentOk || !detail.title.trim()) return null;
  signal.throwIfAborted();
  const chapters = await loadSourceUpstream(sourceId, "chapters", null, () => adapter.getChapters(mangaId, options), adapter.cacheFingerprint);
  const chapter = chapters.find((row) => row.id === chapterId && row.mangaId === mangaId && row.isLocked !== true);
  if (!chapter) return null;
  const adapterLangs = "supportedLanguages" in adapter && Array.isArray((adapter as { supportedLanguages?: unknown }).supportedLanguages)
    ? (adapter as { supportedLanguages: string[] }).supportedLanguages
    : source.supportedLanguages;
  const sourceLang = source.language && /^[a-z]{2}(?:-[a-zA-Z]{2})?$/.test(source.language) ? source.language : undefined;
  const language = chapter.language ?? detail.language ??
    (adapterLangs?.length === 1 ? adapterLangs[0] : undefined) ?? sourceLang;
  if (!language || !/^[a-z]{2}(?:-[a-zA-Z]{2})?$/.test(language)) return null;
  signal.throwIfAborted();
  const result = await loadSourceUpstream(sourceId, "pages", null, () => adapter.getPages(chapterId, { ...options, mangaId }), adapter.cacheFingerprint);
  if (result.chapterId !== chapterId || !result.pages[0]) return null;
  await decodeProbeImage(result.pages[0], sourceId, signal);
  const clearance = facetClearance.get(sourceId);
  const taxonomy = clearance?.fields.includes("genre")
    ? resolveProviderTaxonomy({ sourceId, rawTags: detail.genres, fromDetailEndpoint: true })
    : undefined;
  const facets = clearance ? {
    sourceId,
    clearance: clearance.reference,
    ...(taxonomy ? { taxonomy } : {}),
    ...(clearance.fields.includes("format") ? { format: comicFormat(detail.format) } : {}),
    ...(clearance.fields.includes("status") && detail.status !== "UNKNOWN" ? { status: detail.status.toLowerCase() } : {}),
  } : undefined;
  return {
    ...target,
    title: detail.title,
    chapterLabel: chapter.title,
    chapterNumber: Number.isFinite(chapter.number) ? chapter.number : null,
    language,
    publishedAt: chapter.date,
    checkedAt: new Date().toISOString(),
    facets,
  };
}
