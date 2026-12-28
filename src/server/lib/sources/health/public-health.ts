import { getFriendlyErrorMessage, type SourceErrorCode } from "../error";
import type { SourceHealthSnapshot, SourceRollingStats } from "./types";
import { hasReaderPageEvidence } from "./probe-coverage";
import type { SourceProbeCoverage } from "@/shared/sources/source-types";
import { describeHealthEvidence } from "./health-evidence";

export interface PublicSourceHealth {
  id: string;
  status: "online" | "degraded" | "unavailable" | "unknown";
  latency: string;
  uptime: string;
  message: string;
  checkedAt: string;
  errorCode?: SourceErrorCode;
  sampleCount?: number;
  p95Latency?: string;
  hasSufficientData?: boolean;
  coverage?: SourceProbeCoverage;
  evidence?: ReturnType<typeof describeHealthEvidence>;
}

export interface LivenessSourceHealth {
  status: "ok" | "slow" | "down";
  latencyMs?: number;
  errorCode?: SourceErrorCode;
  error?: string;
}

function failureMessage(snapshot: SourceHealthSnapshot): string {
  return getFriendlyErrorMessage(snapshot.lastFailureCode ?? "UNKNOWN");
}

export function toPublicSourceHealth(
  snapshot: SourceHealthSnapshot,
  rollingStats?: SourceRollingStats | null
): PublicSourceHealth {
  const evidence = describeHealthEvidence(snapshot);
  if (snapshot.status === "HEALTHY") {
    return {
      id: snapshot.sourceId,
      status: "online",
      evidence,
      latency: rollingStats?.hasSufficientData
        ? rollingStats.p95Latency
        : snapshot.latencyMs > 0
        ? `${snapshot.latencyMs}ms`
        : "-",
      uptime: rollingStats?.hasSufficientData ? rollingStats.successRate : "-",
      message: "Server merespons dengan baik.",
      coverage: hasReaderPageEvidence(snapshot) ? "page-references" :
        snapshot.stage === "transport" ? "transport" :
        snapshot.stage === "chapters" ? "chapters" :
        snapshot.stage === "detail" || snapshot.stage === "search" || snapshot.stage === "popular" || snapshot.stage === "health_sample" ? "catalog" : "unknown",
      checkedAt: snapshot.lastCheckedAt,
      sampleCount: rollingStats?.totalSamples ?? 1,
      p95Latency: rollingStats?.hasSufficientData ? rollingStats.p95Latency : undefined,
      hasSufficientData: rollingStats?.hasSufficientData ?? false,
    };
  }

  if (snapshot.status === "DEGRADED" || snapshot.status === "RATE_LIMITED") {
    return {
      id: snapshot.sourceId,
      status: "degraded",
      evidence,
      latency: rollingStats?.hasSufficientData
        ? rollingStats.p95Latency
        : snapshot.latencyMs > 0
        ? `${snapshot.latencyMs}ms`
        : "-",
      uptime: rollingStats?.hasSufficientData ? rollingStats.successRate : "-",
      message: snapshot.status === "RATE_LIMITED"
        ? "Sumber membatasi jumlah pemeriksaan. Coba lagi setelah pembatasan berakhir."
        : snapshot.lastFailureCode
        ? `Pemeriksaan terganggu (${snapshot.consecutiveFailures}/3): ${failureMessage(snapshot)}. Reader mungkin tetap berfungsi.`
        : "Sumber merespons lebih lambat dari biasanya.",
      checkedAt: snapshot.lastCheckedAt,
      errorCode: snapshot.lastFailureCode,
      sampleCount: rollingStats?.totalSamples ?? 1,
      p95Latency: rollingStats?.hasSufficientData ? rollingStats.p95Latency : undefined,
      hasSufficientData: rollingStats?.hasSufficientData ?? false,
    };
  }

  if (snapshot.status === "UNKNOWN") {
    return {
      id: snapshot.sourceId,
      status: "unknown",
      evidence,
      latency: "-",
      uptime: "-",
      message:
        snapshot.lastFailureCode === "NOT_CONFIGURED"
          ? "Kredensial sumber belum dikonfigurasi."
          : snapshot.lastFailureCode
          ? "Pemeriksaan belum memastikan apakah Reader tersedia."
          : "Sumber belum diperiksa.",
      checkedAt: snapshot.lastCheckedAt,
      errorCode: snapshot.lastFailureCode,
      sampleCount: rollingStats?.totalSamples ?? 0,
      hasSufficientData: false,
    };
  }

  return {
    id: snapshot.sourceId,
    status: "unavailable",
    evidence,
    latency: "-",
    uptime: rollingStats?.hasSufficientData ? rollingStats.successRate : "-",
    message: `Pemeriksaan gagal beberapa kali: ${failureMessage(snapshot)}. Reader mungkin masih bisa digunakan.`,
    checkedAt: snapshot.lastCheckedAt,
    errorCode: snapshot.lastFailureCode,
    sampleCount: rollingStats?.totalSamples ?? 1,
    hasSufficientData: rollingStats?.hasSufficientData ?? false,
  };
}

export function createUnknownPublicSourceHealth(sourceId: string): PublicSourceHealth {
  return {
    id: sourceId,
    status: "unknown",
    evidence: describeHealthEvidence(),
    latency: "-",
    uptime: "-",
    message: "Sumber belum diperiksa.",
    checkedAt: "",
    sampleCount: 0,
    hasSufficientData: false,
  };
}

export function toLivenessSourceHealth(snapshot: SourceHealthSnapshot): LivenessSourceHealth {
  if (snapshot.status === "HEALTHY") {
    return { status: "ok", latencyMs: snapshot.latencyMs };
  }

  if (snapshot.status === "DEGRADED" || snapshot.status === "RATE_LIMITED" || snapshot.status === "UNKNOWN") {
    return {
      status: "slow",
      latencyMs: snapshot.latencyMs,
      errorCode: snapshot.lastFailureCode,
      ...(snapshot.lastFailureCode ? { error: failureMessage(snapshot) } : {}),
    };
  }

  return {
    status: "down",
    errorCode: snapshot.lastFailureCode ?? "UNKNOWN",
    error: failureMessage(snapshot),
  };
}
