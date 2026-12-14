import { hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { describeHealthEvidence } from "@/server/lib/sources/health/health-evidence";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { collectOpsStackState, formatStackQuotaSection } from "./ops-stack-state";
import { formatWibTime, sourceDisplayName } from "./message-format";

const MANDATORY_IDS = ["shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komikindo"];
const ADDITIONAL_IDS = ["mangadex", "komiku-ii", "komiknesia", "doujindesu"];

function escapeTelegramMarkdown(value: string): string {
  return value.replace(/([_*`[])/g, "\\$1");
}

export async function formatOperationsOverview(now = new Date()): Promise<string> {
  const ids = [...MANDATORY_IDS, ...ADDITIONAL_IDS];
  const [runtime, snapshots, stack] = await Promise.all([
    getRuntimeSources(),
    sourceHealthStore.getAllSnapshots(ids),
    collectOpsStackState(now).catch(() => null),
  ]);
  const runtimeById = new Map(runtime.map(source => [source.id, source]));
  const rows = new Map(ids.map(id => {
    const source = runtimeById.get(id);
    const snapshot = snapshots[id];
    const evidence = describeHealthEvidence(snapshot, now.getTime());
    const status = !source ? "Not configured" : !isDiscoverySourceSystemEligible(source) ? "Disabled" : evidence.status;
    const failure = evidence.diagnostic;
    const reason = failure ? ` · ${failure.httpStatus ? `HTTP ${failure.httpStatus} · ` : ""}\`${failure.code}\`` : "";
    const pagesReferenced = status !== "Disabled" && evidence.listingFresh && snapshot &&
      hasReaderPageEvidence(snapshot) && !evidence.readerFresh;
    const readerEvidence = evidence.readerFresh ? " · gambar terdekode" : pagesReferenced ? " · referensi halaman" : "";
    return [id, { line: `• ${escapeTelegramMarkdown(sourceDisplayName(id))} · ${status}${reason}${readerEvidence}`, status, evidence }] as const;
  }));
  const groups = (group: string[]) => group.map(id => rows.get(id)?.line).join("\n");
  const rowValues = [...rows.values()];
  const issues = rowValues.filter(row => row.status === "Degraded" || row.status === "Unavailable");
  const operational = rowValues.filter(row => row.status === "Operational").length;
  const decoded = rowValues.filter(row => row.evidence.readerFresh).length;
  const measured = rowValues.filter(row => row.evidence.listingFresh).length;
  const latest = rowValues.map(row => row.evidence.checkedAt).filter(Boolean).sort().at(-1);
  return [
    "*YOMIRRA — OPERATIONS*",
    `*EXECUTIVE OVERVIEW*\n${operational}/${ids.length} Operational · ${issues.length} masalah aktif`,
    `*MANDATORY SOURCES*\n${groups(MANDATORY_IDS)}`,
    `*ADDITIONAL SOURCES*\n${groups(ADDITIONAL_IDS)}`,
    `*ACTIVE ISSUES*\n${issues.length ? issues.map(row => row.line).join("\n") : "Belum ada masalah aktif pada bukti yang segar."}`,
    `*INFRASTRUCTURE*\n${stack ? `Redis: ${stack.redisAvailable ? "tersedia" : "belum terverifikasi"} · Catalog: \`${stack.catalog.mode}\`` : "Belum terverifikasi."}`,
    `*RESOURCE USAGE*\n${stack ? formatStackQuotaSection(stack) : "Belum terverifikasi."}`,
    `*BUKTI & CAKUPAN*\n${latest ? formatWibTime(latest) : "Belum ada probe"} · ${measured}/${ids.length} pemeriksaan segar · ${decoded} sampel decode reader segar`,
  ].join("\n\n");
}
