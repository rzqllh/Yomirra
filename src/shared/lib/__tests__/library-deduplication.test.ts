import { describe, expect, it } from "vitest";
import { groupVerifiedCatalogEntries, type CanonicalEvidenceEntry } from "../canonical-identity";
import {
  canManuallyMergeGroups,
  evaluateDuplicateCandidate,
  findDuplicateReviewSuggestions,
  type DeduplicationWorkProfile,
} from "../library-deduplication";
import {
  createEmptyLibraryIdentityOverlay,
  markNotSameInOverlay,
  mergeClustersInOverlay,
  splitMemberInOverlay,
} from "../library-identity-overlay";

const profile = (overrides: Partial<DeduplicationWorkProfile> & { groupKey: string; title: string }): DeduplicationWorkProfile => ({
  sourceBindings: [{ sourceId: "shinigami", mangaId: overrides.groupKey }],
  ...overrides,
});

describe("Wave 3 3-Layer Deduplication & History-Only Grouping", () => {
  it("Layer 1: groups saved library + history-only works with Komiku II equivalence and overlay clusters while enforcing conflict rules", () => {
    const saved: CanonicalEvidenceEntry[] = [
      { id: "saved-1", sourceId: "shinigami", mangaId: "nano-machine" },
    ];
    const historyOnly: CanonicalEvidenceEntry[] = [
      { sourceId: "komiku", mangaId: "nano-id" },
      { sourceId: "komiku-ii", mangaId: "901::star-general" },
      { sourceId: "komiku-ii", mangaId: "901" },
    ];

    // Before overlay: history-only works appear separately, Komiku II alias auto-groups cleanly.
    const baseline = groupVerifiedCatalogEntries(saved, { historyEntries: historyOnly });
    expect(baseline).toHaveLength(3);

    // After manual merge overlay of shinigami::nano-machine + komiku::nano-id:
    const merged = mergeClustersInOverlay(
      createEmptyLibraryIdentityOverlay(),
      [{ sourceId: "shinigami", mangaId: "nano-machine" }],
      [{ sourceId: "komiku", mangaId: "nano-id" }],
      { sourceId: "komiku", mangaId: "nano-id" }
    );
    if ("blockedReason" in merged) throw new Error("unexpected");

    const grouped = groupVerifiedCatalogEntries(saved, {
      historyEntries: historyOnly,
      overlay: merged.overlay,
    });
    expect(grouped).toHaveLength(2);
    const nanoGroup = grouped.find((g) => g.sourceBindings.some((b) => b.mangaId === "nano-machine"))!;
    expect(nanoGroup.sourceBindings).toHaveLength(2);
    expect(nanoGroup.preferredPrimary).toEqual({ sourceId: "komiku", mangaId: "nano-id" });

    // Splitting separates non-destructively back into 3 groups.
    const afterSplit = splitMemberInOverlay(
      merged.overlay,
      nanoGroup.sourceBindings,
      { sourceId: "komiku", mangaId: "nano-id" }
    );
    expect(groupVerifiedCatalogEntries(saved, { historyEntries: historyOnly, overlay: afterSplit })).toHaveLength(3);
  });

  it("Layer 2: suggests exact & fuzzy matches (Saintess vs Saint with corroboration) while blocking sequels/remakes/spin-offs", () => {
    const empty = createEmptyLibraryIdentityOverlay();
    const saintess = profile({
      groupKey: "g-saintess",
      title: "The Saintess Adopted by the Grand Duke",
      author: "Aria Kim",
      genres: ["Fantasy", "Romance", "Drama"],
      sourceBindings: [{ sourceId: "shinigami", mangaId: "saintess" }],
    });
    const saint = profile({
      groupKey: "g-saint",
      title: "The Saint Adopted by the Grand Duke",
      author: "Aria Kim",
      genres: ["Fantasy", "Romance", "Slice of Life"],
      sourceBindings: [{ sourceId: "komiku", mangaId: "saint" }],
    });
    const exactMatch = profile({
      groupKey: "g-exact",
      title: "Nano Machine",
      sourceBindings: [{ sourceId: "westmanga", mangaId: "nano" }],
    });
    const exactDup = profile({
      groupKey: "g-exact-2",
      title: "Nano-Machine!",
      sourceBindings: [{ sourceId: "asurascans", mangaId: "nano-a" }],
    });

    const saintSuggestion = evaluateDuplicateCandidate(saintess, saint, empty);
    expect(saintSuggestion).not.toBeNull();
    expect(saintSuggestion?.score).toBeGreaterThanOrEqual(0.84);
    expect(saintSuggestion?.corroboratingSignals).toContain("author");

    const exactSuggestion = evaluateDuplicateCandidate(exactMatch, exactDup, empty);
    expect(exactSuggestion?.reason).toBe("exact-title");
    expect(exactSuggestion?.score).toBe(1);

    // Hard conflict rules: sequel / spin-off / remake never suggested
    const soloBase = profile({ groupKey: "solo", title: "Solo Leveling", sourceBindings: [{ sourceId: "shinigami", mangaId: "sl" }] });
    const soloRagnarok = profile({ groupKey: "solo-rag", title: "Solo Leveling: Ragnarok", sourceBindings: [{ sourceId: "komiku", mangaId: "slr" }] });
    const season2 = profile({ groupKey: "s2", title: "Nano Machine Season 2", sourceBindings: [{ sourceId: "komiku", mangaId: "nm2" }] });
    const remake = profile({ groupKey: "remake", title: "Nano Machine Remake", sourceBindings: [{ sourceId: "komiku", mangaId: "nmr" }] });

    expect(evaluateDuplicateCandidate(soloBase, soloRagnarok, empty)).toBeNull();
    expect(evaluateDuplicateCandidate(exactMatch, season2, empty)).toBeNull();
    expect(evaluateDuplicateCandidate(exactMatch, remake, empty)).toBeNull();

    // Score 0.84-0.89 without corroborating signals must NOT be suggested
    const borderlineA = profile({
      groupKey: "b1",
      title: "The Secret Life of the Northern Duke",
      author: "Author One",
      genres: ["Action"],
      sourceBindings: [{ sourceId: "shinigami", mangaId: "b1" }],
    });
    const borderlineB = profile({
      groupKey: "b2",
      title: "The Secret Wife of the Northern Duke",
      author: "Totally Different Writer",
      genres: ["Comedy"],
      sourceBindings: [{ sourceId: "komiku", mangaId: "b2" }],
    });
    const borderlineRes = evaluateDuplicateCandidate(borderlineA, borderlineB, empty);
    if (borderlineRes) {
      expect(borderlineRes.score).toBeGreaterThanOrEqual(0.9);
    }

    const suggestions = findDuplicateReviewSuggestions([saintess, saint, exactMatch, exactDup, soloBase, soloRagnarok], empty);
    expect(suggestions.map((s) => s.reason)).toEqual(["exact-title", "high-similarity"]);
  });

  it("enforces negative user decisions to block both direct suggestions and transitive merges", () => {
    const aRef = { sourceId: "shinigami", mangaId: "work-a" };
    const bRef = { sourceId: "komiku", mangaId: "work-b" };
    const cRef = { sourceId: "mangadex", mangaId: "work-c" };

    // Mark A and B as not the same work
    const withNotSame = markNotSameInOverlay(createEmptyLibraryIdentityOverlay(), [aRef], [bRef]);
    // Merge A and C into one cluster {A, C}
    const mergedAC = mergeClustersInOverlay(withNotSame, [aRef], [cRef]);
    if ("blockedReason" in mergedAC) throw new Error("A+C should be allowed");

    // Trying to merge {A, C} with B must be blocked transitively because A != B!
    const transitiveCheck = canManuallyMergeGroups(
      { members: [], sourceBindings: [aRef, cRef] },
      { members: [], sourceBindings: [bRef] },
      mergedAC.overlay
    );
    expect(transitiveCheck).toEqual({ allowed: false, reason: "negative-decision" });

    const mergeAttempt = mergeClustersInOverlay(mergedAC.overlay, [cRef], [bRef]);
    expect(mergeAttempt).toEqual({ blockedReason: "negative-decision" });
  });
});
