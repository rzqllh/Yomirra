import type { NextRequest } from "next/server";
import { postMappings } from "@/server/modules/library/mappings/mappings.controller";

export function POST(request: NextRequest) {
  return postMappings(request);
}
