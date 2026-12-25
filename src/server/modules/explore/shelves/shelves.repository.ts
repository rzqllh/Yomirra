import { getEditorialStore } from "@/server/lib/explore/editorial-store";
import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import type { SourceReadOptions } from "@/shared/sources/source-types";

export function eligibleShelfSources(source: string, disabled: string[], options: SourceReadOptions) {
  return discoverySourceIds(source, disabled, options);
}

export function getActiveShelfEdition(at: string) {
  return getEditorialStore().active(at);
}

export function findShelfRows(ids: string[]) {
  return getCanonicalStore().listEnrichedPage("", ids.length, ids);
}
