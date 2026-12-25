import { malRankingSchema } from "@/server/common/validation/catalog-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { getMalPopular } from "@/server/lib/metadata/mal-popular";
import { getServerReadOptions } from "@/server/lib/sources/content-access";

export async function GET(request: NextRequest) {
  const options = await getServerReadOptions();
  const searchParams = request.nextUrl.searchParams;
  const parsed = malRankingSchema.safeParse(searchParams.get("type"));
  const rankingType = parsed.success ? parsed.data : "bypopularity";

  const feed = await getMalPopular(options.hideNsfw !== false, rankingType);
  if (feed.status !== "ready") {
    return NextResponse.json(
      { error: { code: feed.status === "unconfigured" ? "MAL_NOT_CONFIGURED" : "MAL_UNAVAILABLE", message: feed.message } },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }
  return NextResponse.json({ data: feed }, { headers: { "Cache-Control": "private, no-store" } });
}
