import { getHealthReadiness } from "@/server/modules/health/readiness/readiness.controller";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export function GET() {
  return getHealthReadiness();
}
