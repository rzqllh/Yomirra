import { shelfSourceSchema } from "@/server/common/validation/catalog-input.schema";
import { NextResponse, type NextRequest } from "next/server";
import { getEditorialShelves } from "./shelves.service";
import { getVerifiedRequestReadOptions } from "@/server/common/http/request-read-options";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";

export async function getShelves(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  const parsed = shelfSourceSchema.safeParse(request.nextUrl.searchParams.get("source") ?? "all");
  if (!parsed.success) {
    return NextResponse.json({ error: { code: "INVALID_SOURCE" } }, { status: 400, headers });
  }
  const source = parsed.data;
  try {
    const options = await getVerifiedRequestReadOptions(request);
    const disabled = parseDisabledSourceIdsCookie(request.cookies.get("yomirra-disabled-sources")?.value);
    const data = await getEditorialShelves(source, disabled, options);
    return NextResponse.json({ data }, { headers });
  } catch {
    return NextResponse.json({ error: { code: "SHELVES_UNAVAILABLE" } }, { status: 503, headers });
  }
}
