export const READABLE_BASE_PUBLICATION_PROJECTION = "readable-base-v1";

// The owner's release waiver covers the base factual projection for configured
// discovery sources. Live chapter evidence, safe ratings and projection validation
// remain separate requirements. Restricted sources are ineligible for this cohort.
const baseProjectionSources = new Set([
  "shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komikindo",
  "mangadex", "komiku-ii", "komiknesia",
]);

/** @param {string} sourceId @param {string} projection */
export function hasPublicationClearance(sourceId, projection) {
  return projection === READABLE_BASE_PUBLICATION_PROJECTION && baseProjectionSources.has(sourceId);
}
