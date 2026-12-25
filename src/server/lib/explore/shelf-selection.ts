import type { ShelfEdition } from "./editorial-store";

// Different editorial focuses can give the same selection different slugs.
// Compare unordered membership, but keep the first shelf's reading order.
export function distinctShelves(shelves: ShelfEdition["shelves"]) {
  const slugs = new Set<string>();
  const titles = new Set<string>();
  const selections = new Set<string>();
  const result: ShelfEdition["shelves"] = [];
  for (const shelf of shelves) {
    const canonicalIds = [...new Set(shelf.canonicalIds)];
    if (!canonicalIds.length) continue;
    const title = shelf.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const selection = JSON.stringify([...canonicalIds].sort());
    if (slugs.has(shelf.slug) || titles.has(title) || selections.has(selection)) continue;
    slugs.add(shelf.slug);
    titles.add(title);
    selections.add(selection);
    result.push({ ...shelf, canonicalIds });
  }
  return result;
}
