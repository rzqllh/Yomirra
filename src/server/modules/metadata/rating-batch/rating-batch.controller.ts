import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { ratingBatchSchema } from "./rating-batch.schema";
import { getRatingBatch } from "./rating-batch.service";

export async function postRatingBatch(req: NextRequest) {
  const rateLimit = await checkRateLimit(req, 30, 60, false, "rating-batch");
  if (!rateLimit.success) {
    return NextResponse.json({ error: rateLimit.unavailable ? "Service temporarily unavailable" : "Too many requests" }, {
      status: rateLimit.unavailable ? 503 : 429,
      headers: rateLimit.headers,
    });
  }
  try {
    const body = await readBoundedJson(req, 16 * 1024);
    if (!body.ok && body.status === 413) {
      return NextResponse.json({ error: "Rating batch payload too large" }, { status: 413 });
    }
    const parsed = ratingBatchSchema.safeParse(body.ok ? body.data : undefined);
    if (!parsed.success) {
      return NextResponse.json({ error: "Missing or invalid titles array" }, { status: 400 });
    }
    const results = await getRatingBatch(parsed.data.titles);
    return NextResponse.json({ data: results });
  } catch (error) {
    console.error("Rating batch error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
