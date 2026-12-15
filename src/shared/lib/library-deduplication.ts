import type { CanonicalEvidenceEntry, CanonicalSourceIdentity, VerifiedCatalogGroup } from "./canonical-identity";
import {
  canonicalPairKey,
  isBlockedByNegativeDecision,
  type LibraryIdentityOverlay,
} from "./library-identity-overlay";

export interface DeduplicationWorkProfile {
  groupKey: string;
  title: string;
  altTitles?: readonly string[];
  author?: string;
  genres?: readonly string[];
  format?: string;
  status?: string;
  isNsfw?: boolean;
  canonicalWorkId?: string;
  sourceBindings: readonly CanonicalSourceIdentity[];
}

export interface DuplicateReviewSuggestion {
  pairKey: string;
  left: DeduplicationWorkProfile;
  right: DeduplicationWorkProfile;
  score: number;
  reason: "exact-title" | "high-similarity" | "corroborated-similarity";
  corroboratingSignals: string[];
}

const SEQUEL_OR_VARIANT_KEYWORDS = new Set([
  "ragnarok",
  "shippuden",
  "gaiden",
  "spinoff",
  "sidestory",
  "anthology",
  "remake",
  "reboot",
  "reprise",
  "retold",
  "zero",
  "origins",
  "sequel",
  "season",
  "part",
  "cour",
]);

const ROMAN_NUMERALS: Record<string, string> = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
};

export function normalizeWorkTitle(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizePerson(raw?: string): string {
  if (!raw) return "";
  return normalizeWorkTitle(raw);
}

function extractTitleConflictSignature(rawTitle: string): {
  sequelTokens: string[];
  years: string[];
  hasVariantPhrase: boolean;
} {
  const lower = rawTitle.toLowerCase();
  const years = Array.from(lower.matchAll(/\b(19\d{2}|20\d{2})\b/g)).map((m) => m[1]);
  const normalized = normalizeWorkTitle(rawTitle);
  const tokens = normalized.split(" ").filter(Boolean);
  const sequelTokens: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const next = tokens[i + 1];
    if (SEQUEL_OR_VARIANT_KEYWORDS.has(token)) {
      if ((token === "season" || token === "part" || token === "cour") && next && /^\d+$/.test(next)) {
        sequelTokens.push(`${token}:${next}`);
      } else {
        sequelTokens.push(token);
      }
      continue;
    }
    if (token in ROMAN_NUMERALS && i > 0) {
      sequelTokens.push(`num:${ROMAN_NUMERALS[token]}`);
      continue;
    }
    if (/^s[2-9]$/.test(token) && i > 0) {
      sequelTokens.push(`season:${token.slice(1)}`);
      continue;
    }
    if (i === tokens.length - 1 && /^[2-9]$/.test(token) && tokens.length >= 2) {
      sequelTokens.push(`num:${token}`);
    }
  }

  const hasVariantPhrase =
    /\b(?:spin\s*off|side\s*story|after\s*story|next\s*generations|new\s*era)\b/i.test(rawTitle);
  if (hasVariantPhrase) {
    if (/\bspin\s*off\b/i.test(rawTitle)) sequelTokens.push("spinoff");
    if (/\bside\s*story\b/i.test(rawTitle)) sequelTokens.push("sidestory");
    if (/\bafter\s*story\b/i.test(rawTitle)) sequelTokens.push("afterstory");
    if (/\bnext\s*generations\b/i.test(rawTitle)) sequelTokens.push("nextgenerations");
  }

  return {
    sequelTokens: Array.from(new Set(sequelTokens)).sort(),
    years: Array.from(new Set(years)).sort(),
    hasVariantPhrase,
  };
}

export function hasHardTitleConflict(left: DeduplicationWorkProfile, right: DeduplicationWorkProfile): boolean {
  if (Boolean(left.isNsfw) !== Boolean(right.isNsfw)) return true;
  if (left.canonicalWorkId && right.canonicalWorkId && left.canonicalWorkId !== right.canonicalWorkId) {
    return true;
  }

  const sigL = extractTitleConflictSignature(left.title);
  const sigR = extractTitleConflictSignature(right.title);

  if (JSON.stringify(sigL.sequelTokens) !== JSON.stringify(sigR.sequelTokens)) {
    return true;
  }
  if (sigL.years.length > 0 && sigR.years.length > 0 && JSON.stringify(sigL.years) !== JSON.stringify(sigR.years)) {
    return true;
  }
  return false;
}

function stemTitleToken(token: string): string {
  if (token === "saintess") return "saint";
  if (token === "villainess") return "villain";
  if (token === "empress") return "emperor";
  if (token === "duchess") return "duke";
  if (token === "princess") return "prince";
  if (token === "sorceress") return "sorcerer";
  if (token === "magus") return "mage";
  if (token.length > 4 && token.endsWith("ess")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("s")) return token.slice(0, -1);
  return token;
}

function bigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let matches = 0;
  let totalB = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    totalB++;
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }
  const totalA = a.length - 1;
  return (2 * matches) / (totalA + totalB);
}

function tokenJaccard(tokensA: string[], tokensB: string[]): number {
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection++;
  }
  return intersection / (setA.size + setB.size - intersection);
}

function computeTitlePairSimilarity(titleA: string, titleB: string): {
  score: number;
  exact: boolean;
  stemAliasMatched: boolean;
} {
  const normA = normalizeWorkTitle(titleA);
  const normB = normalizeWorkTitle(titleB);
  if (!normA || !normB) return { score: 0, exact: false, stemAliasMatched: false };
  if (normA === normB) return { score: 1, exact: true, stemAliasMatched: false };
  if (normA.length <= 4 && normB.length <= 4) {
    return { score: 0, exact: false, stemAliasMatched: false };
  }

  const tokensA = normA.split(" ").filter(Boolean);
  const tokensB = normB.split(" ").filter(Boolean);
  const stemmedA = tokensA.map(stemTitleToken).join(" ");
  const stemmedB = tokensB.map(stemTitleToken).join(" ");

  const rawDice = bigramDice(normA, normB);
  const rawToken = tokenJaccard(tokensA, tokensB);
  const rawScore = 0.65 * rawDice + 0.35 * rawToken;

  const stemAliasMatched = stemmedA === stemmedB && normA !== normB;
  const stemDice = bigramDice(stemmedA, stemmedB);
  const stemToken = tokenJaccard(stemmedA.split(" "), stemmedB.split(" "));
  const stemScore = (0.6 * stemDice + 0.4 * stemToken) * (stemAliasMatched ? 0.92 : 0.95);

  return {
    score: Math.max(rawScore, stemScore),
    exact: false,
    stemAliasMatched,
  };
}

function collectCorroboratingSignals(
  left: DeduplicationWorkProfile,
  right: DeduplicationWorkProfile,
  stemAliasMatched: boolean
): string[] {
  const signals: string[] = [];
  const authorL = normalizePerson(left.author);
  const authorR = normalizePerson(right.author);
  if (authorL && authorR && (authorL === authorR || bigramDice(authorL, authorR) >= 0.85)) {
    signals.push("author");
  }
  const genresL = new Set((left.genres ?? []).map((g) => normalizeWorkTitle(g)).filter(Boolean));
  const genresR = new Set((right.genres ?? []).map((g) => normalizeWorkTitle(g)).filter(Boolean));
  if (genresL.size > 0 && genresR.size > 0) {
    let overlap = 0;
    for (const g of genresL) {
      if (genresR.has(g)) overlap++;
    }
    const union = genresL.size + genresR.size - overlap;
    if (overlap >= 2 || (union > 0 && overlap / union >= 0.5)) {
      signals.push("genres");
    }
  }
  if (left.format && right.format && normalizeWorkTitle(left.format) === normalizeWorkTitle(right.format)) {
    signals.push("format");
  }
  if (left.status && right.status && normalizeWorkTitle(left.status) === normalizeWorkTitle(right.status)) {
    signals.push("status");
  }
  if (stemAliasMatched) {
    signals.push("alias-stem");
  }
  return signals;
}

export function groupOverlayPairKey(
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[]
): string {
  const keysA = refsA.map((r) => `${r.sourceId}::${r.mangaId}`).sort();
  const keysB = refsB.map((r) => `${r.sourceId}::${r.mangaId}`).sort();
  const a = keysA[0] ?? "";
  const b = keysB[0] ?? "";
  return a.localeCompare(b) <= 0 ? `${a}||${b}` : `${b}||${a}`;
}

export function isGroupPairDismissed(
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[],
  overlay: LibraryIdentityOverlay
): boolean {
  const dismissed = overlay.dismissedSuggestions ?? {};
  for (const a of refsA) {
    for (const b of refsB) {
      if (dismissed[canonicalPairKey(a, b)]) return true;
    }
  }
  return false;
}

export function evaluateDuplicateCandidate(
  left: DeduplicationWorkProfile,
  right: DeduplicationWorkProfile,
  overlay: LibraryIdentityOverlay
): DuplicateReviewSuggestion | null {
  if (left.groupKey === right.groupKey) return null;
  if (hasHardTitleConflict(left, right)) return null;
  if (isBlockedByNegativeDecision(left.sourceBindings, right.sourceBindings, overlay)) return null;
  if (isGroupPairDismissed(left.sourceBindings, right.sourceBindings, overlay)) return null;

  const leftCandidates = [left.title, ...(left.altTitles ?? [])].filter(Boolean);
  const rightCandidates = [right.title, ...(right.altTitles ?? [])].filter(Boolean);

  let bestScore = 0;
  let bestExact = false;
  let bestStemAlias = false;

  for (const titleL of leftCandidates) {
    for (const titleR of rightCandidates) {
      const result = computeTitlePairSimilarity(titleL, titleR);
      if (result.score > bestScore) {
        bestScore = result.score;
        bestExact = result.exact;
        bestStemAlias = result.stemAliasMatched;
      }
    }
  }

  if (bestExact) {
    return {
      pairKey: groupOverlayPairKey(left.sourceBindings, right.sourceBindings),
      left,
      right,
      score: 1,
      reason: "exact-title",
      corroboratingSignals: collectCorroboratingSignals(left, right, false),
    };
  }

  const corroboratingSignals = collectCorroboratingSignals(left, right, bestStemAlias);
  if (bestScore >= 0.9) {
    return {
      pairKey: groupOverlayPairKey(left.sourceBindings, right.sourceBindings),
      left,
      right,
      score: Number(bestScore.toFixed(3)),
      reason: "high-similarity",
      corroboratingSignals,
    };
  }

  if (bestScore >= 0.84 && corroboratingSignals.length > 0) {
    return {
      pairKey: groupOverlayPairKey(left.sourceBindings, right.sourceBindings),
      left,
      right,
      score: Number(bestScore.toFixed(3)),
      reason: "corroborated-similarity",
      corroboratingSignals,
    };
  }

  return null;
}

export function findDuplicateReviewSuggestions(
  profiles: readonly DeduplicationWorkProfile[],
  overlay: LibraryIdentityOverlay,
  limit = 10
): DuplicateReviewSuggestion[] {
  const suggestions: DuplicateReviewSuggestion[] = [];
  for (let i = 0; i < profiles.length; i++) {
    for (let j = i + 1; j < profiles.length; j++) {
      const candidate = evaluateDuplicateCandidate(profiles[i], profiles[j], overlay);
      if (candidate) suggestions.push(candidate);
    }
  }
  return suggestions
    .sort((a, b) => b.score - a.score || a.pairKey.localeCompare(b.pairKey))
    .slice(0, limit);
}

export function canManuallyMergeGroups<T extends CanonicalEvidenceEntry>(
  left: Pick<VerifiedCatalogGroup<T>, "members" | "sourceBindings">,
  right: Pick<VerifiedCatalogGroup<T>, "members" | "sourceBindings">,
  overlay: LibraryIdentityOverlay
): { allowed: true } | { allowed: false; reason: "negative-decision" | "canonical-conflict" } {
  const leftWorkIds = new Set(left.members.map((m) => m.canonicalWorkId).filter(Boolean));
  const rightWorkIds = new Set(right.members.map((m) => m.canonicalWorkId).filter(Boolean));
  for (const id of leftWorkIds) {
    if (rightWorkIds.size > 0 && !rightWorkIds.has(id)) {
      return { allowed: false, reason: "canonical-conflict" };
    }
  }
  if (isBlockedByNegativeDecision(left.sourceBindings, right.sourceBindings, overlay)) {
    return { allowed: false, reason: "negative-decision" };
  }
  return { allowed: true };
}
