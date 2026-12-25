import type { NextRequest } from "next/server";
import { postRatingBatch } from "@/server/modules/metadata/rating-batch/rating-batch.controller";

export const dynamic = "force-dynamic";

export function POST(req: NextRequest) {
  return postRatingBatch(req);
}
