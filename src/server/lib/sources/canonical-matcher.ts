import { createHash } from "node:crypto";
import { matchTitles, normalizeTitle } from "@/shared/lib/title-matcher";
import type { CanonicalMirror, MangaDetail } from "@/shared/sources/source-types";
import { logger } from "@/server/config/logger";
import {
  getGeminiGateway,
  type AiGatewayFailureReason,
  type AiGatewayResult,
  type GeminiGatewayRequest,
} from "@/server/lib/ai/gemini-gateway";
import { metadataEnrichmentSchema, type AiTaskData } from "@/server/lib/ai/schemas";
import { buildCanonicalVerificationPrompt } from "@/server/lib/ai/prompts";
import {
  canonicalSeriesSchema,
  sourceMappingSchema,
  type CanonicalSeries,
  type SourceMapping,
} from "./canonical-schema";
import { getCanonicalStore, type CanonicalStore } from "./canonical-store";

export const CANONICAL_MATCH_THRESHOLDS = {
  high: 0.9,
  medium: 0.75,
  authorMatch: 0.85,
  authorMismatch: 0.7,
} as const;

const MAX_ALT_TITLES = 80;
const MAX_CANONICAL_ID = 160;

type CanonicalFormat = "manga" | "manhwa" | "manhua" | "comic";
type CanonicalStatus = "ongoing" | "completed" | "hiatus";

export interface CanonicalMatchCandidate {
  sourceId: string;
  sourceSlug: string;
  title: string;
  alternativeTitles?: readonly string[];
  author?: string | null;
  coverUrl?: string | null;
  format?: string | null;
  status?: string | null;
  language?: string | null;
  sourceUrl?: string | null;
  latestChapterNum?: number | null;
  chapterTimestamps?: readonly string[];
  scanlatorGroup?: string | null;
}

export interface CanonicalMatchTarget {
  canonicalId: string;
  primaryTitle: string;
  altTitles?: readonly string[];
  author?: string | null;
  coverUrl?: string | null;
  latestChapterNum?: number | null;
  status?: string | null;
  format?: string | null;
}

export interface CanonicalMatchTargetContext {
  coverUrls?: readonly (string | null | undefined)[];
  latestChapterNums?: readonly (number | null | undefined)[];
}

export interface CanonicalMatchFeatures {
  titleScore: number;
  author: "match" | "mismatch" | "unknown";
  cover: "match" | "unknown";
  chapterCount: "match" | "mismatch" | "unknown";
}

export interface CanonicalMatchAssessment {
  confidence: "HIGH" | "MEDIUM" | "LOW";
  score: number;
  normalizedTitle: string;
  features: CanonicalMatchFeatures;
}

export type CanonicalResolutionDecision =
  | "existing_mapping"
  | "created"
  | "matched_high_confidence"
  | "matched_verified"
  | "rejected_verification"
  | "verification_unavailable"
  | "verification_pending";

export type CanonicalVerificationOutcome =
  | {
      ok: true;
      verified: boolean;
      confidence: number;
      reason: string;
      source: "cache" | "live";
    }
  | {
      ok: false;
      verified: false;
      fallback: true;
      reason: AiGatewayFailureReason;
    };

export interface CanonicalResolution {
  canonicalId: string | null;
  decision: CanonicalResolutionDecision;
  mapping?: SourceMapping;
  series?: CanonicalSeries;
  assessment?: CanonicalMatchAssessment;
  verification?: CanonicalVerificationOutcome;
  verificationPromise?: Promise<CanonicalResolution>;
}

export type CanonicalVerificationGateway = {
  generate(
    request: GeminiGatewayRequest<"canonical_verification">,
  ): Promise<AiGatewayResult<AiTaskData<"canonical_verification">>>;
};

export interface ResolveCanonicalCandidateOptions {
  store?: CanonicalStore;
  gateway?: CanonicalVerificationGateway | null;
  now?: () => number;
  clientId?: string;
  /**
   * When false (production default) medium-confidence collisions schedule the
   * Gemini check without blocking the caller. Tests/batch jobs can set true.
   */
  awaitBackgroundVerification?: boolean;
}

export interface VerifyCanonicalCollisionInput {
  candidate: CanonicalMatchCandidate;
  target: CanonicalMatchTarget;
  score: number;
  gateway: CanonicalVerificationGateway | null;
  clientId?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clip(value: string | null | undefined, max: number): string {
  return (value ?? "").trim().slice(0, max);
}

function normalizedTitles(
  primary: string | null | undefined,
  alternates: readonly (string | null | undefined)[] = [],
): string[] {
  const seen = new Set<string>();
  for (const raw of [primary, ...alternates]) {
    const normalized = normalizeTitle(raw ?? "");
    if (normalized) seen.add(normalized);
  }
  return [...seen];
}

function similarityScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return matchTitles(a, b).score;
}

function titleScoreFor(candidate: CanonicalMatchCandidate, target: CanonicalMatchTarget): number {
  const candidateTitles = normalizedTitles(candidate.title, candidate.alternativeTitles);
  const targetTitles = normalizedTitles(target.primaryTitle, target.altTitles);
  let best = 0;
  for (const a of candidateTitles) {
    for (const b of targetTitles) {
      best = Math.max(best, similarityScore(a, b));
      if (best === 1) return 1;
    }
  }
  return best;
}

function authorMatchStatus(
  candidateAuthor: string | null | undefined,
  targetAuthor: string | null | undefined,
): CanonicalMatchFeatures["author"] {
  const a = normalizeTitle(candidateAuthor ?? "");
  const b = normalizeTitle(targetAuthor ?? "");
  if (!a || !b) return "unknown";
  if (a === b || a.includes(b) || b.includes(a)) return "match";
  const score = similarityScore(a, b);
  if (score >= CANONICAL_MATCH_THRESHOLDS.authorMatch) return "match";
  if (score < CANONICAL_MATCH_THRESHOLDS.authorMismatch) return "mismatch";
  return "unknown";
}

function coverSignature(raw: string | null | undefined): { full: string; filename: string } | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const full = `${url.hostname}${url.pathname}`.toLowerCase();
    const filename = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "")
      .toLowerCase();
    return { full, filename };
  } catch {
    const full = trimmed.split("?")[0]?.toLowerCase() ?? "";
    if (!full) return null;
    return { full, filename: full.split("/").filter(Boolean).at(-1) ?? "" };
  }
}

function hasCoverMatch(
  candidateCover: string | null | undefined,
  targetCovers: readonly (string | null | undefined)[],
): boolean {
  const left = coverSignature(candidateCover);
  if (!left) return false;
  for (const raw of targetCovers) {
    const right = coverSignature(raw);
    if (!right) continue;
    if (left.full === right.full) return true;
    if (left.filename.length >= 10 && left.filename === right.filename) return true;
  }
  return false;
}

function chapterMatchStatus(
  candidateChapter: number | null | undefined,
  targetChapters: readonly (number | null | undefined)[],
): CanonicalMatchFeatures["chapterCount"] {
  if (typeof candidateChapter !== "number" || !Number.isFinite(candidateChapter) || candidateChapter < 0) {
    return "unknown";
  }
  let bestDiff = Number.POSITIVE_INFINITY;
  let bestRatio = Number.POSITIVE_INFINITY;
  for (const raw of targetChapters) {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) continue;
    const diff = Math.abs(candidateChapter - raw);
    const max = Math.max(candidateChapter, raw, 1);
    bestDiff = Math.min(bestDiff, diff);
    bestRatio = Math.min(bestRatio, diff / max);
  }
  if (!Number.isFinite(bestDiff)) return "unknown";
  if (bestDiff <= 1 || bestRatio <= 0.12) return "match";
  if (bestDiff >= 8 && bestRatio >= 0.35) return "mismatch";
  return "unknown";
}

/**
 * Deterministic cross-source assessment. Title normalization is the gate;
 * author, cover and chapter-count evidence only tune the score/class.
 * Heuristics can reach HIGH for auto-linking, never CONFIRMED.
 */
export function assessCanonicalMatch(
  candidate: CanonicalMatchCandidate,
  target: CanonicalMatchTarget,
  context: CanonicalMatchTargetContext = {},
): CanonicalMatchAssessment {
  const normalizedTitle = normalizeTitle(candidate.title);
  const titleScore = titleScoreFor(candidate, target);
  const author = authorMatchStatus(candidate.author, target.author);
  const cover = hasCoverMatch(candidate.coverUrl, [
    target.coverUrl,
    ...(context.coverUrls ?? []),
  ])
    ? "match"
    : "unknown";
  const chapterCount = chapterMatchStatus(candidate.latestChapterNum, [
    target.latestChapterNum,
    ...(context.latestChapterNums ?? []),
  ]);

  let score = titleScore;
  if (author === "match") score += 0.05;
  else if (author === "mismatch") score -= 0.12;
  if (cover === "match") score += 0.04;
  if (chapterCount === "match") score += 0.03;
  else if (chapterCount === "mismatch") score -= 0.06;
  score = clamp(score, 0, 1);

  const titleGate = titleScore >= CANONICAL_MATCH_THRESHOLDS.medium;
  const heuristicsSupportedTitle =
    titleGate ||
    (titleScore >= 0.65 && author === "match" && (cover === "match" || chapterCount === "match"));

  let confidence: CanonicalMatchAssessment["confidence"] = "LOW";
  if (
    heuristicsSupportedTitle &&
    author !== "mismatch" &&
    score >= CANONICAL_MATCH_THRESHOLDS.high
  ) {
    confidence = "HIGH";
  } else if (heuristicsSupportedTitle && score >= CANONICAL_MATCH_THRESHOLDS.medium) {
    confidence = "MEDIUM";
  }

  return {
    confidence,
    score,
    normalizedTitle,
    features: { titleScore, author, cover, chapterCount },
  };
}

export function findBestCanonicalMatch<T extends CanonicalMatchTarget>(
  candidate: CanonicalMatchCandidate,
  targets: readonly T[],
  contextFor?: (target: T) => CanonicalMatchTargetContext,
): { target: T; assessment: CanonicalMatchAssessment } | null {
  let best: { target: T; assessment: CanonicalMatchAssessment } | null = null;
  for (const target of targets) {
    const assessment = assessCanonicalMatch(candidate, target, contextFor?.(target));
    if (!best) {
      best = { target, assessment };
      continue;
    }
    const rankDelta =
      confidenceRank(assessment.confidence) - confidenceRank(best.assessment.confidence);
    if (rankDelta > 0 || (rankDelta === 0 && assessment.score > best.assessment.score)) {
      best = { target, assessment };
    }
  }
  return best;
}

function confidenceRank(confidence: CanonicalMatchAssessment["confidence"]): number {
  return confidence === "HIGH" ? 2 : confidence === "MEDIUM" ? 1 : 0;
}

function normalizeFormat(value: string | null | undefined): CanonicalFormat {
  const lower = value?.trim().toLowerCase();
  if (lower === "manhwa" || lower === "manhua" || lower === "comic") return lower;
  return "manga";
}

function normalizeStatus(value: string | null | undefined): CanonicalStatus | null {
  const lower = value?.trim().toLowerCase();
  if (!lower) return null;
  if (["ongoing", "berlanjut", "publishing"].includes(lower)) return "ongoing";
  if (["completed", "complete", "tamat", "finished"].includes(lower)) return "completed";
  if (["hiatus", "on hold"].includes(lower)) return "hiatus";
  return null;
}

export function buildCanonicalId(candidate: CanonicalMatchCandidate): string {
  const normalized = normalizeTitle(candidate.title)
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .slice(0, 64);
  const suffix = createHash("sha256")
    .update(`${candidate.sourceId.trim().toLowerCase()}|${candidate.sourceSlug.trim()}`)
    .digest("hex")
    .slice(0, 12);
  return `canon:${normalized || "series"}:${suffix}`.slice(0, MAX_CANONICAL_ID);
}

function candidateAltTitles(candidate: CanonicalMatchCandidate): string[] {
  const seen = new Set<string>([normalizeTitle(candidate.title)]);
  const result: string[] = [];
  for (const raw of candidate.alternativeTitles ?? []) {
    const title = clip(raw, 300);
    const normalized = normalizeTitle(title);
    if (!title || !normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(title);
    if (result.length >= MAX_ALT_TITLES) break;
  }
  return result;
}

export function buildCanonicalSeries(
  candidate: CanonicalMatchCandidate,
  nowIso: string,
  canonicalId: string = buildCanonicalId(candidate),
): CanonicalSeries {
  const primaryTitle = clip(candidate.title || candidate.sourceSlug, 300) || "Untitled";
  return canonicalSeriesSchema.parse({
    canonicalId,
    primaryTitle,
    altTitles: candidateAltTitles(candidate),
    format: normalizeFormat(candidate.format),
    author: clip(candidate.author, 200) || null,
    status: normalizeStatus(candidate.status),
    coverUrl: clip(candidate.coverUrl, 2048) || null,
    cleanedSynopsis: null,
    vibeTags: [],
    enrichmentVersion: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

export function buildSourceMapping(
  candidate: CanonicalMatchCandidate,
  canonicalId: string,
  matchConfidence: number,
  nowIso: string,
): SourceMapping {
  const sourceId = candidate.sourceId.trim().toLowerCase();
  const sourceSlug = clip(candidate.sourceSlug, 300);
  const latest =
    typeof candidate.latestChapterNum === "number" && Number.isFinite(candidate.latestChapterNum)
      ? Math.max(0, candidate.latestChapterNum)
      : null;
  return sourceMappingSchema.parse({
    id: `${sourceId}:${sourceSlug}`.slice(0, 200),
    canonicalId,
    sourceId,
    sourceSlug,
    sourceUrl: clip(candidate.sourceUrl, 2048),
    sourceTitle: clip(candidate.title || sourceSlug, 300) || sourceSlug,
    language: clip(candidate.language, 24) || "id",
    scanlatorGroup: clip(candidate.scanlatorGroup, 200) || null,
    latestChapterNum: latest,
    chapterTimestamps: (candidate.chapterTimestamps ?? [])
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim().slice(0, 64))
      .slice(0, 12),
    matchConfidence: clamp(matchConfidence, 0, 1),
    lastVerifiedAt: nowIso,
  });
}

async function createCanonical(
  store: CanonicalStore,
  candidate: CanonicalMatchCandidate,
  nowIso: string,
): Promise<{ series: CanonicalSeries; mapping: SourceMapping }> {
  const series = buildCanonicalSeries(candidate, nowIso);
  const mapping = buildSourceMapping(candidate, series.canonicalId, 1, nowIso);
  await store.upsertSeries(series);
  await store.upsertMapping(mapping);
  return { series, mapping };
}

async function attachToSeries(
  store: CanonicalStore,
  candidate: CanonicalMatchCandidate,
  series: CanonicalSeries,
  matchConfidence: number,
  nowIso: string,
): Promise<{ series: CanonicalSeries; mapping: SourceMapping }> {
  const known = new Set(
    [series.primaryTitle, ...series.altTitles].map((title) => normalizeTitle(title)),
  );
  const additions: string[] = [];
  for (const raw of [candidate.title, ...(candidate.alternativeTitles ?? [])]) {
    const title = clip(raw, 300);
    const normalized = normalizeTitle(title);
    if (!title || !normalized || known.has(normalized)) continue;
    known.add(normalized);
    additions.push(title);
    if (series.altTitles.length + additions.length >= MAX_ALT_TITLES) break;
  }

  let nextSeries = series;
  if (additions.length > 0) {
    nextSeries = canonicalSeriesSchema.parse({
      ...series,
      altTitles: [...series.altTitles, ...additions].slice(0, MAX_ALT_TITLES),
      updatedAt: nowIso,
    });
    await store.upsertSeries(nextSeries);
  }

  const mapping = buildSourceMapping(candidate, nextSeries.canonicalId, matchConfidence, nowIso);
  await store.upsertMapping(mapping);
  return { series: nextSeries, mapping };
}

export async function verifyCanonicalCollision(
  input: VerifyCanonicalCollisionInput,
): Promise<CanonicalVerificationOutcome> {
  if (!input.gateway) {
    return { ok: false, verified: false, fallback: true, reason: "disabled" };
  }
  const built = buildCanonicalVerificationPrompt({
    candidate: {
      sourceId: input.candidate.sourceId,
      sourceSlug: input.candidate.sourceSlug,
      title: input.candidate.title,
      alternativeTitles: input.candidate.alternativeTitles,
      author: input.candidate.author,
      coverUrl: input.candidate.coverUrl,
      latestChapterNum: input.candidate.latestChapterNum,
    },
    target: {
      canonicalId: input.target.canonicalId,
      primaryTitle: input.target.primaryTitle,
      altTitles: input.target.altTitles,
      author: input.target.author,
      status: input.target.status,
      format: input.target.format,
    },
    score: input.score,
  });

  const result = await input.gateway.generate({
    taskType: "canonical_verification",
    prompt: built.prompt,
    cacheInput: built.cacheInput,
    clientId: input.clientId ?? "background:canonical-matcher",
    systemInstruction: built.systemInstruction,
  });

  if (!result.ok) {
    return { ok: false, verified: false, fallback: true, reason: result.reason };
  }
  return {
    ok: true,
    verified: result.data.isSameSeries,
    confidence: result.data.confidence,
    reason: result.data.reason,
    source: result.source,
  };
}

export async function resolveCanonicalCandidate(
  candidate: CanonicalMatchCandidate,
  options: ResolveCanonicalCandidateOptions = {},
): Promise<CanonicalResolution> {
  const store = options.store ?? getCanonicalStore();
  const now = options.now ?? (() => Date.now());
  const sourceId = candidate.sourceId.trim().toLowerCase();
  const sourceSlug = candidate.sourceSlug.trim();
  if (!sourceId || !sourceSlug) {
    throw new Error("Canonical candidate requires sourceId and sourceSlug");
  }
  const normalizedCandidate: CanonicalMatchCandidate = {
    ...candidate,
    sourceId,
    sourceSlug,
  };

  const existing = await store.getMapping(sourceId, sourceSlug);
  if (existing) {
    const series = await store.getSeries(existing.canonicalId);
    return {
      decision: "existing_mapping",
      canonicalId: existing.canonicalId,
      mapping: existing,
      ...(series ? { series } : {}),
    };
  }

  const seriesList = await store.listSeries();
  let best: { target: CanonicalMatchTarget; series: CanonicalSeries; assessment: CanonicalMatchAssessment } | null = null;
  for (const series of seriesList) {
    const preliminary = assessCanonicalMatch(normalizedCandidate, series);
    if (preliminary.features.titleScore < 0.5) continue;
    const context: CanonicalMatchTargetContext = {};
    if (
      typeof normalizedCandidate.latestChapterNum === "number" &&
      Number.isFinite(normalizedCandidate.latestChapterNum)
    ) {
      try {
        const mappings = await store.listMappings(series.canonicalId);
        context.latestChapterNums = mappings.map((mapping) => mapping.latestChapterNum);
      } catch (error) {
        logger.debug("Canonical mapping context unavailable", {
          canonicalId: series.canonicalId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const assessment = assessCanonicalMatch(normalizedCandidate, series, context);
    if (!best) {
      best = { target: series, series, assessment };
      continue;
    }
    const rankDelta =
      confidenceRank(assessment.confidence) - confidenceRank(best.assessment.confidence);
    if (rankDelta > 0 || (rankDelta === 0 && assessment.score > best.assessment.score)) {
      best = { target: series, series, assessment };
    }
  }

  const nowIso = new Date(now()).toISOString();

  if (best && best.assessment.confidence === "HIGH") {
    const linked = await attachToSeries(
      store,
      normalizedCandidate,
      best.series,
      best.assessment.score,
      nowIso,
    );
    return {
      decision: "matched_high_confidence",
      canonicalId: linked.series.canonicalId,
      mapping: linked.mapping,
      series: linked.series,
      assessment: best.assessment,
    };
  }

  if (best && best.assessment.confidence === "MEDIUM") {
    const targetSeries = best.series;
    const targetAssessment = best.assessment;
    const task = async (): Promise<CanonicalResolution> => {
      const gateway: CanonicalVerificationGateway | null =
        options.gateway === undefined ? getGeminiGateway() : options.gateway;
      const outcome = await verifyCanonicalCollision({
        candidate: normalizedCandidate,
        target: targetSeries,
        score: targetAssessment.score,
        gateway,
        clientId: options.clientId,
      });

      if (outcome.ok && outcome.verified) {
        const confidence = clamp(
          Math.max(targetAssessment.score, outcome.confidence),
          0,
          1,
        );
        const linked = await attachToSeries(
          store,
          normalizedCandidate,
          targetSeries,
          confidence,
          nowIso,
        );
        return {
          decision: "matched_verified",
          canonicalId: linked.series.canonicalId,
          mapping: linked.mapping,
          series: linked.series,
          assessment: targetAssessment,
          verification: outcome,
        };
      }

      const created = await createCanonical(store, normalizedCandidate, nowIso);
      return {
        decision: outcome.ok ? "rejected_verification" : "verification_unavailable",
        canonicalId: created.series.canonicalId,
        mapping: created.mapping,
        series: created.series,
        assessment: targetAssessment,
        verification: outcome,
      };
    };

    if (options.awaitBackgroundVerification) return task();

    const verificationPromise = task();
    void verificationPromise.catch((error) => {
      logger.warn("Canonical background verification failed", {
        error: error instanceof Error ? error.message : String(error),
        sourceId,
        sourceSlug,
      });
    });
    return {
      decision: "verification_pending",
      canonicalId: null,
      assessment: targetAssessment,
      verificationPromise,
    };
  }

  const created = await createCanonical(store, normalizedCandidate, nowIso);
  return {
    decision: "created",
    canonicalId: created.series.canonicalId,
    mapping: created.mapping,
    series: created.series,
    ...(best ? { assessment: best.assessment } : {}),
  };
}

function toCanonicalMirror(mapping: SourceMapping): CanonicalMirror {
  return {
    canonicalId: mapping.canonicalId,
    sourceId: mapping.sourceId,
    sourceSlug: mapping.sourceSlug,
    sourceTitle: mapping.sourceTitle,
    sourceUrl: mapping.sourceUrl,
    language: mapping.language,
    ...(mapping.scanlatorGroup ? { scanlatorGroup: mapping.scanlatorGroup } : {}),
    ...(typeof mapping.latestChapterNum === "number"
      ? { latestChapterNum: mapping.latestChapterNum }
      : {}),
    matchConfidence: mapping.matchConfidence,
    lastVerifiedAt: mapping.lastVerifiedAt,
  };
}

export async function listCanonicalMirrors(
  canonicalId: string,
  store: CanonicalStore = getCanonicalStore(),
): Promise<CanonicalMirror[]> {
  const mappings = await store.listMappings(canonicalId);
  return mappings.map(toCanonicalMirror);
}

export async function resolveCanonicalMirrors(
  sourceId: string,
  sourceSlug: string,
  options: { store?: CanonicalStore } = {},
): Promise<{ canonicalId: string; mirrors: CanonicalMirror[] } | null> {
  const normalizedSourceId = sourceId.trim().toLowerCase();
  const normalizedSlug = sourceSlug.trim();
  if (!normalizedSourceId || !normalizedSlug) return null;
  const store = options.store ?? getCanonicalStore();
  const mapping = await store.getMapping(normalizedSourceId, normalizedSlug);
  if (!mapping) return null;
  const mirrors = await listCanonicalMirrors(mapping.canonicalId, store);
  return { canonicalId: mapping.canonicalId, mirrors };
}

export interface DetailCanonicalOptions {
  store?: CanonicalStore;
}

/**
 * Detail data-layer decoration: only reads existing mappings. Missing or
 * unavailable canonical storage leaves the source detail untouched.
 */
export async function attachCanonicalMirrorsToDetail(
  sourceId: string,
  detail: MangaDetail,
  options: DetailCanonicalOptions = {},
): Promise<MangaDetail> {
  try {
    const resolved = await resolveCanonicalMirrors(sourceId, detail.id, options);
    if (!resolved) return detail;
    const series = await (options.store ?? getCanonicalStore()).getSeries(resolved.canonicalId)
      .catch(() => null);
    const metadata = series && series.enrichmentVersion > 0
      ? metadataEnrichmentSchema.safeParse({
          cleanedSynopsis: series.cleanedSynopsis, vibeTags: series.vibeTags, readerRadar: series.readerRadar,
        })
      : null;
    return {
      ...detail,
      ...(metadata?.success ? {
        description: metadata.data.cleanedSynopsis,
        vibeTags: metadata.data.vibeTags,
        readerRadar: metadata.data.readerRadar,
      } : {}),
      canonicalId: resolved.canonicalId,
      mirrors: resolved.mirrors,
    };
  } catch (error) {
    logger.debug("Canonical mirrors unavailable for detail", {
      sourceId,
      mangaId: detail.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return detail;
  }
}

export function canonicalCandidateFromDetail(
  sourceId: string,
  detail: MangaDetail,
): CanonicalMatchCandidate {
  const alternativeTitles = [
    ...(detail.alternativeTitles ?? []),
    ...(detail.originalTitle ? [detail.originalTitle] : []),
  ];
  return {
    sourceId,
    sourceSlug: detail.id,
    title: detail.title,
    alternativeTitles,
    author: detail.author ?? null,
    coverUrl: detail.coverUrl,
    format: detail.format ?? null,
    status: detail.status,
    language: detail.language ?? null,
    sourceUrl: "",
    latestChapterNum: null,
  };
}
