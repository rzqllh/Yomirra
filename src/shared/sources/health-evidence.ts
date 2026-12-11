import type { SourceErrorCode, SourceHealthStage } from "./source-types";

export type OperationalStatus = "Operational" | "Degraded" | "Unavailable" | "Cache-only" | "Stale" | "Unknown" | "Not configured" | "Disabled";

export interface SourceHealthEvidence {
  status: OperationalStatus;
  checkedAt?: string;
  readerAt?: string;
  readerFresh: boolean;
  listingFresh: boolean;
  diagnostic?: {
    code: SourceErrorCode;
    httpStatus?: number;
    stage?: SourceHealthStage;
    observedAt?: string | null;
  };
  origin: "upstream-probe" | "none";
  delivery?: "stored-observation" | "response-cache";
}
