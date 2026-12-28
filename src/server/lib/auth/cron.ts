import { env } from "@/env";
import { secretsEqual } from "./admin-auth";

function matchesBearerSecret(request: Request, rawSecret: string | undefined): boolean {
  const secret = rawSecret?.trim();
  const header = request.headers.get("authorization");
  return Boolean(secret && header && secretsEqual(header, `Bearer ${secret}`));
}

export function isCronAuthorized(request: Request): boolean {
  return matchesBearerSecret(request, env.CRON_SECRET);
}

export function isOpsCronAuthorized(request: Request): boolean {
  return matchesBearerSecret(request, env.OPS_CRON_SECRET || env.CRON_SECRET);
}
