import { postDeployNotify } from "@/server/modules/ops/deploy-notify/deploy-notify.controller";

export function POST(request: Request) {
  return postDeployNotify(request);
}
