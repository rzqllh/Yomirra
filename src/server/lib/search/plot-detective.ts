import { getGeminiGateway, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildPlotDetectivePrompt } from "@/server/lib/ai/prompts";
import { normalizeQuery, sanitizePrompt } from "@/server/lib/cache/normalizer";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import { isExactNormalizedTitleMatch } from "@/shared/lib/title-matcher";
import type { PlotCandidate, PlotSearchResult } from "@/shared/types/search";
import { enrichedCatalog, projectCanonicalHit } from "./canonical-catalog";
import { distinctTitles, searchAcrossTitles, type FanoutOptions } from "./title-fanout";

import { clueTerms, conceptEvidence, canonicalConcept, isGenericClue } from "./search-evidence";

interface PlotOptions extends FanoutOptions {
  gateway?: GeminiGateway;
}

async function catalogClueMatches(query: string, options: PlotOptions): Promise<{ candidates: PlotCandidate[]; scanned: boolean }> {
  const terms = clueTerms(query);
  if (terms.length < 2 || terms.every(isGenericClue)) return { candidates: [], scanned: false };
  const sources = new Set(options.sourceIds);
  const ranked: PlotCandidate[] = [];
  let scanned = false;
  for await (const row of enrichedCatalog(options.store ?? getCanonicalStore())) {
    if (options.signal?.aborted) return { candidates: [], scanned };
    const hit = projectCanonicalHit(row, sources, options.readOptions);
    if (!hit) continue;
    scanned = true;
    const text = normalizeQuery([hit.manga.title, hit.manga.description].join(" "));
    const tags = new Set((hit.manga.genres ?? []).map(canonicalConcept));
    const matched = terms.filter(term => conceptEvidence(term, tags, text));
    if (matched.length < Math.max(2, Math.ceil(terms.length * 2 / 3)) || !matched.some(term => !isGenericClue(term))) continue;
    ranked.push({ title: hit.manga.title, aliases: [], confidence: matched.length / terms.length, reason: `Petunjuk dalam metadata: ${matched.join(", ")}.`, hit, partial: matched.length < terms.length, evidence: "catalog" });
    ranked.sort((a,b) => b.confidence - a.confidence || a.title.localeCompare(b.title));
    if (ranked.length > 5) ranked.pop();
  }
  return { candidates: ranked, scanned };
}

export async function searchPlot(query: string, clientId: string, options: PlotOptions): Promise<PlotSearchResult> {
  const cleaned = sanitizePrompt(query, 1200);
  const fallback = { ok: false, fallback: true } as const;
  if (!normalizeQuery(cleaned) || !options.sourceIds.length || options.signal?.aborted) return fallback;
  const terms = clueTerms(cleaned);
  if (terms.length === 0 || terms.every(isGenericClue)) return { ok: true, candidates: [], needsClue: true, method: "catalog" };
  const localMatches = await catalogClueMatches(cleaned, options);
  if (localMatches.candidates.some(candidate => !candidate.partial)) return { ok: true, candidates: localMatches.candidates, method: "catalog" };
  if (options.signal?.aborted) return fallback;
  const response = await (options.gateway ?? getGeminiGateway()).generate({
    taskType: "plot_detective", clientId, ...buildPlotDetectivePrompt(cleaned),
  });
  if (options.signal?.aborted) return fallback;
  if (!response.ok) {
    const { candidates, scanned } = localMatches;
    return scanned ? { ok: true, candidates, method: "catalog", needsClue: !candidates.length } : fallback;
  }

  // Only the guesses are cached. Source availability and access are specific to this request.
  const store = options.store ?? getCanonicalStore();
  const sources = new Set(options.sourceIds);
  const series = await store.listSeries().catch(() => []);
  const byTitle = new Map<string, PlotCandidate>();
  for (const guess of [...response.data.candidates].sort((a, b) => b.confidence - a.confidence)) {
    const key = normalizeQuery(guess.title);
    if (!key || byTitle.has(key)) continue;
    const names = distinctTitles([guess.title, ...guess.aliases]);
    const local = series.find((row) =>
      names.some((name) => isExactNormalizedTitleMatch(name, row.primaryTitle, row.altTitles)),
    );
    const mappings = local ? await store.listMappings(local.canonicalId).catch(() => []) : [];
    const hit = local ? projectCanonicalHit({
      ...local, bindings: mappings.map((m) => [m.sourceId, m.sourceSlug]),
    }, sources, options.readOptions) : null;
    byTitle.set(key, { ...guess, hit, partial: false });
  }

  // Keep the three-source cap across the entire request, including alternate spellings.
  const deadline = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const expired = new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true }));
  const candidates: PlotCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of byTitle.values()) {
    if (!candidate.hit) {
      const names = distinctTitles([candidate.title, ...candidate.aliases]);
      const result = signal.aborted ? null : await Promise.race([
        searchAcrossTitles(names, { ...options, store, signal, firstMatchOnly: true }), expired,
      ]);
      candidate.hit = result?.items[0] ?? null;
      candidate.partial = !candidate.hit && (!result || result.partial || signal.aborted);
    }
    if (candidate.hit) {
      const { sourceId, manga } = candidate.hit;
      const identity = manga.canonicalId ?? JSON.stringify([sourceId, manga.id]);
      if (seen.has(identity)) continue;
      seen.add(identity);
    }
    candidates.push(candidate);
  }
  // A verified source title is not proof of the remembered plot. Keep that distinction.
  const { candidates: catalogCandidates } = localMatches;
  const verifiedIds = new Set(catalogCandidates.flatMap(candidate => candidate.hit ? [candidate.hit.manga.canonicalId] : []));
  const assisted = candidates.filter(candidate => !candidate.hit?.manga.canonicalId || !verifiedIds.has(candidate.hit.manga.canonicalId)).map(candidate => ({ ...candidate, evidence: "title-only" as const }));
  const combined = [...catalogCandidates, ...assisted].slice(0, 5);
  return combined.length ? { ok: true, candidates: combined, method: "assisted" } : fallback;
}
