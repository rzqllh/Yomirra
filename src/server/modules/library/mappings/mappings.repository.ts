import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import type { MappingRefs } from "./mappings.schema";

export function allowedMappingSources(disabled: string[]) {
  return discoverySourceIds("all", disabled, { hideNsfw: true });
}

export function lookupMappings(refs: MappingRefs) {
  return getCanonicalStore().lookupMirrors(refs.map(({ sourceId, mangaId }) => ({ sourceId, sourceSlug: mangaId })));
}
