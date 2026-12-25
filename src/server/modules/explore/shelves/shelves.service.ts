import { distinctShelves } from "@/server/lib/explore/shelf-selection";
import { projectCanonicalHit } from "@/server/lib/search/canonical-catalog";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { EditorialShelf } from "@/shared/types/editorial";
import { eligibleShelfSources, findShelfRows, getActiveShelfEdition } from "./shelves.repository";

export async function getEditorialShelves(source: string, disabled: string[], options: SourceReadOptions): Promise<EditorialShelf[]> {
  const sources = await eligibleShelfSources(source, disabled, options);
  const edition = await getActiveShelfEdition(new Date().toISOString());
  if (!edition || !sources.size) return [];
  // Only the edition is shared. Resolve current availability and access on every request.
  const ids = [...new Set(edition.shelves.flatMap((s) => s.canonicalIds))];
  const rows = await findShelfRows(ids);
  const hits = new Map(rows.map((row) => [row.canonicalId, projectCanonicalHit(row, sources, options)]));
  const visible = edition.shelves.map((shelf) => ({
    ...shelf, canonicalIds: shelf.canonicalIds.filter((id) => hits.get(id)),
  }));
  return distinctShelves(visible).map(({ slug, title, description, canonicalIds }) => ({
    slug, title, subtitle: description ?? "", items: canonicalIds.map((id) => hits.get(id)!),
  }));
}
