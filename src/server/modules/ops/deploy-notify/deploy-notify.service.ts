import { sourceRegistry } from "@/shared/sources/source-registry";
import { readDeployRedisState, sendDeployNotification } from "./deploy-notify.repository";

export async function notifyDeployment(commitHash: string, environment: string, url: string) {
  const redisStatus = await readDeployRedisState();
  const activeSources = sourceRegistry.filter(s => s.isEnabled).length;
  const totalSources = sourceRegistry.length;

  const message = `🚀 *Deployment berhasil*\n\n` +
    `Environment: \`${environment}\`\n` +
    `Commit: \`${commitHash.substring(0, 7)}\`\n` +
    `URL: [Yomirra](${url})\n\n` +
    `*Smoke test*\n` +
    `Redis: ${redisStatus}\n` +
    `Source aktif: ${activeSources} / ${totalSources}`;

  await sendDeployNotification(message);
}
