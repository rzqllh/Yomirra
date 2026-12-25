import type { NextRequest } from "next/server";
import { postQuality } from "@/server/modules/sources/quality/quality.controller";

export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return postQuality(request);
}
