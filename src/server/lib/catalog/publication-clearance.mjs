export const READABLE_BASE_PUBLICATION_PROJECTION = "readable-base-v1";

/** @type {ReadonlyArray<{ sourceId: string, projection: string, reference: string }>} */
const publicationClearances = [];

/** @param {string} sourceId @param {string} projection */
export function hasPublicationClearance(sourceId, projection) {
  return publicationClearances.some((entry) => entry.sourceId === sourceId &&
    entry.projection === projection && entry.reference.trim().length > 0);
}
