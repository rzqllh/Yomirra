import { allowedMappingSources, lookupMappings } from "./mappings.repository";
import type { MappingRefs } from "./mappings.schema";

export async function getLibraryMappings(refs: MappingRefs, disabled: string[]) {
  const allowed = await allowedMappingSources(disabled);
  const eligible = refs.filter((ref) => allowed.has(ref.sourceId));
  if (!eligible.length) return [];
  const rows = await lookupMappings(eligible);
  return rows.filter((row) => allowed.has(row.sourceId))
    .map(({ canonicalId, sourceId, sourceSlug }) => ({ canonicalId, sourceId, mangaId: sourceSlug }));
}
