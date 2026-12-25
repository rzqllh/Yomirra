import { shelfSourceSchema } from "@/server/common/validation/catalog-input.schema";
import { NextResponse, type NextRequest } from "next/server";
import { distinctShelves, getEditorialStore } from "@/server/lib/explore/editorial-store";
import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { projectCanonicalHit } from "@/server/lib/search/canonical-catalog";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";
import type { EditorialShelf } from "@/shared/types/editorial";

export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const parsed = shelfSourceSchema.safeParse(request.nextUrl.searchParams.get("source") ?? "all");
  if (!parsed.success) {
    return NextResponse.json({ error: { code: "INVALID_SOURCE" } }, { status: 400, headers });
  }
  const source = parsed.data;
  try {
    const options = await getVerifiedRequestReadOptions(request);
    const disabled = parseDisabledSourceIdsCookie(request.cookies.get("yomirra-disabled-sources")?.value);
    const sources = await discoverySourceIds(source, disabled, options);
    const edition = await getEditorialStore().active(new Date().toISOString());
    if (!edition || !sources.size) return NextResponse.json({ data: [] }, { headers });
    // Only the edition is shared. Resolve current availability and access on every request.
    const ids = [...new Set(edition.shelves.flatMap((s) => s.canonicalIds))];
    const rows = await getCanonicalStore().listEnrichedPage("", ids.length, ids);
    const hits = new Map(rows.map((row) => [row.canonicalId, projectCanonicalHit(row, sources, options)]));
    // Source and access filters can leave two different shelves with the same visible books.
    const visible = edition.shelves.map((shelf) => ({
      ...shelf, canonicalIds: shelf.canonicalIds.filter((id) => hits.get(id)),
    }));
    const data: EditorialShelf[] = distinctShelves(visible).map(({ slug, title, description, canonicalIds }) => ({
      slug, title, subtitle: description ?? "", items: canonicalIds.map((id) => hits.get(id)!),
    }));
    return NextResponse.json({ data }, { headers });
  } catch {
    return NextResponse.json({ error: { code: "SHELVES_UNAVAILABLE" } }, { status: 503, headers });
  }
}
