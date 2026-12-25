import { NextResponse } from "next/server";
import { getReadiness } from "./readiness.service";

export async function getHealthReadiness() {
  const result = await getReadiness();
  return NextResponse.json(result.data, {
    status: result.isDegraded ? 503 : 200,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
