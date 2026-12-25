import { env } from "@/server/config/env";
import { secretsEqual } from "./admin-auth";

export function isCronAuthorized(request: Request): boolean {
  const secret = env.CRON_SECRET?.trim();
  const header = request.headers.get("authorization");
  return Boolean(secret && header && secretsEqual(header, `Bearer ${secret}`));
}
