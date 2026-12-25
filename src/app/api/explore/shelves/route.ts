import type { NextRequest } from "next/server";
import { getShelves } from "@/server/modules/explore/shelves/shelves.controller";

export function GET(request: NextRequest) {
  return getShelves(request);
}
