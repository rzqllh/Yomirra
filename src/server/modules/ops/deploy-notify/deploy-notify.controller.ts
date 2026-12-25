import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { deploymentNotifySchema } from "@/server/common/validation/ops-input.schema";
import { NextResponse } from "next/server";
import { env } from "@/server/config/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { notifyDeployment } from "./deploy-notify.service";
import { logger } from "@/server/config/logger";

export async function postDeployNotify(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!env.VERCEL_DEPLOY_SECRET || !authHeader || !secretsEqual(authHeader, `Bearer ${env.VERCEL_DEPLOY_SECRET}`)) {
    logger.warn("Unauthorized attempt to trigger deploy notify");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = req.body ? await readBoundedJson(req, 16 * 1024) : { ok: true as const, data: {} };
    if (!body.ok) return NextResponse.json({ error: body.status === 413 ? "Payload too large" : "Invalid payload" }, { status: body.status });
    const parsed = deploymentNotifySchema.safeParse(body.data);
    if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    const commitHash = parsed.data.commit || readRuntimeEnv("VERCEL_GIT_COMMIT_SHA", process.env.VERCEL_GIT_COMMIT_SHA) || "unknown";
    const environment = process.env.NODE_ENV || "production";
    const url = env.NEXT_PUBLIC_APP_URL;

    await notifyDeployment(commitHash, environment, url);

    return NextResponse.json({ success: true });
  } catch (error: any) {
    logger.error("Deploy notify error", { error: error.message });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
