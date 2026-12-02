// @vitest-environment node
import { expect, it } from "vitest";

// Diagnostic only: ordinary CI remains hermetic. No credentials, chapter,
// image or user-data access. Log counts and classifications, not raw content.
it.skipIf(process.env.YOMIRRA_LIVE_FILTER_EVIDENCE !== "1")(
  "observes the real built-in metadata and filter adapter paths",
  async () => {
    delete process.env.REDIS_URL;
    const { sources } = await import("../adapters");
    const { canonicalizeFilterValue } = await import("@/shared/lib/search-intelligence");
    const { SourceError } = await import("../error");
    const { isContentVisible } = await import("@/shared/sources/content-policy");
    const report = async (source: typeof sources[number]) => {
      const row: Record<string, unknown> = { source: source.id, capability: source.capabilities.filters === true };
      try {
        const facets = await source.getFilters();
        row.facetCounts = { genres: facets.genres.length, formats: facets.formats.length, statuses: facets.statuses.length };
        if (source.isNsfw) {
          row.outcome = "TAXONOMY_ONLY_CONTENT_POLICY";
          return row;
        }
        const action = facets.genres.find(term => canonicalizeFilterValue("genre", term.id, term.name).id === "action");
        const romance = facets.genres.find(term => canonicalizeFilterValue("genre", term.id, term.name).id === "romance");
        if (!source.capabilities.filters || !action) {
          const sample = await source.getPopular(1, { hideNsfw: true });
          row.outcome = "UNFILTERED_TRANSPORT_ONLY";
          row.count = sample.mangas.filter(item => isContentVisible(item, true)).length;
          return row;
        }
        const selection = [action.id, ...(romance ? ["-" + romance.id] : [])];
        const sample = await source.search("", 1, { "genre[]": selection }, { hideNsfw: true });
        const visible = sample.mangas.filter(item => isContentVisible(item, true));
        row.count = visible.length;
        row.hasNextPage = sample.hasNextPage;
        row.partial = sample.partial === true;
        row.outcome = "NO_VERIFIABLE_SAMPLE";
        if (visible[0]) {
          const detail = await source.getDetail(visible[0].id, { hideNsfw: true });
          const genres = new Set(detail.genres.map(genre => canonicalizeFilterValue("genre", genre, genre).id));
          row.knownDetailGenres = genres.size;
          if (genres.size > 0) {
            row.outcome = genres.has("action") && (!romance || !genres.has("romance"))
              ? "ONE_MATCH_VERIFIED" : "SAMPLE_MISMATCH";
          }
        }
      } catch (error) {
        const e = SourceError.classify(error, source.id, "search");
        row.outcome = "UPSTREAM_UNVERIFIED";
        row.errorCode = e.code;
        row.httpStatus = e.statusCode;
      }
      return row;
    };
    // Limit concurrent providers; existing adapters retain their normal
    // outbound validation, request timeouts and source-specific bounds.
    const observations: Record<string, unknown>[] = [];
    for (let i = 0; i < sources.length; i += 2) {
      const rows = await Promise.all(sources.slice(i, i + 2).map(report));
      for (const row of rows) {
        observations.push(row);
        console.log("ADAPTER_FILTER_OBSERVATION " + JSON.stringify(row));
      }
    }
    expect(observations).toHaveLength(sources.length);
    // Passing this diagnostic only means observations were collected.
    // A blocked or mismatched source remains unverified.
  },
  210_000,
);
