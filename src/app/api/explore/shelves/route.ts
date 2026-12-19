import { NextResponse, type NextRequest } from "next/server";
import { getEditorialStore } from "@/server/lib/explore/editorial-store";
import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { projectCanonicalHit } from "@/server/lib/search/canonical-catalog";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";
import type { EditorialShelf } from "@/shared/types/editorial";

export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const source = request.nextUrl.searchParams.get("source")?.trim() ?? "all";
  if (!source || source.length > 64) {
    return NextResponse.json({ error: { code: "INVALID_SOURCE" } }, { status: 400, headers });
  }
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
    const data: EditorialShelf[] = edition.shelves.flatMap(({ slug, title, description, canonicalIds }) => {
      const items = canonicalIds.flatMap((id) => hits.get(id) ?? []);
      return items.length ? [{ slug, title, subtitle: description ?? "", items }] : [];
    });
    return NextResponse.json({ data }, { headers });
  } catch {
    return NextResponse.json({ error: { code: "SHELVES_UNAVAILABLE" } }, { status: 503, headers });
  }
}
