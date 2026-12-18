import { comicPreview } from "@/shared/lib/social-preview";
import { cache } from "react";
import { Metadata } from "next";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { getServerReadOptions, loadSourceDetail, loadSourceChapters } from "@/server/lib/sources/content-access";
import { MangaDetailView } from "@/components/komik/manga-detail-view";
import { getManifestUrlFromCookie } from "@/server/lib/sources/server-manifest";
import { DeadSourceRecovery } from "@/components/komik/dead-source-recovery";
import { MangaDetailErrorState } from "@/components/komik/manga-detail-error-state";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { SourceError, type SourceErrorCode } from "@/server/lib/sources/error";
import { formatChapterLoadError } from "@/server/lib/sources/chapter-error-copy";
import { loadMangaUpdatesReference } from "@/server/lib/metadata/manga-updates";
import type { SourceReadOptions } from "@/shared/sources/source-types";

const getCachedReadOptions = cache(() => getServerReadOptions());
const getCachedManifestUrl = cache((sourceId: string) => getManifestUrlFromCookie(sourceId));
const getCachedSource = cache((sourceId: string, manifestUrl?: string) =>
  sourceManager.getSource(sourceId, manifestUrl)
);
const getCachedSourceDetail = cache(async (
  sourceId: string,
  mangaId: string,
  manifestUrl: string | undefined,
  readOptions: SourceReadOptions
) => {
  const source = await getCachedSource(sourceId, manifestUrl);
  return loadSourceDetail(source, mangaId, readOptions);
});

function decodeRouteParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export async function generateMetadata({
  params
}: {
  params: Promise<{ sourceId: string; mangaId: string }>
}): Promise<Metadata> {
  const rawParams = await params;
  const normalizedSourceId = decodeRouteParam(rawParams.sourceId).toLowerCase().trim();
  const mangaId = decodeRouteParam(rawParams.mangaId);
  try {
    const [readOptions, manifestUrl] = await Promise.all([
      getCachedReadOptions(),
      getCachedManifestUrl(normalizedSourceId),
    ]);
    const detail = await getCachedSourceDetail(normalizedSourceId, mangaId, manifestUrl, readOptions);
    const cleanedDescription = detail.description?.replace(/\s+/g, " ").trim();
    const description = cleanedDescription
        ? cleanedDescription.length > 150
          ? `${cleanedDescription.slice(0, 150)}...`
          : cleanedDescription
        : `Baca ${detail.title} di Yomirra.`;
    const source = getSourceMetadata(normalizedSourceId);
    return {
      title: `${detail.title} - Yomirra`,
      description,
      ...(source && !source.isNsfw && !source.isDynamic && !manifestUrl
        ? comicPreview(normalizedSourceId, mangaId, detail, description) : {}),
    };
  } catch {
    return { title: "Komik tidak ditemukan - Yomirra" };
  }
}

export const dynamic = "force-dynamic";

export default async function MangaDetailPage({
  params,
}: {
  params: Promise<{ sourceId: string; mangaId: string }>;
}) {
  const rawParams = await params;
  const normalizedSourceId = decodeRouteParam(rawParams.sourceId).toLowerCase().trim();
  const mangaId = decodeRouteParam(rawParams.mangaId);

  let detail;
  let chapters;
  let chapterLoadError: string | undefined;
  let errorState: {
    type: "content_restricted" | "disabled" | "not_found" | "dead" | "network_error";
    message?: string;
    recoveryHealth?: {
      status: "BROKEN" | "RATE_LIMITED" | "DEGRADED";
      errorCode?: SourceErrorCode;
      message?: string;
    };
  } | null = null;

  try {
    const [readOptions, manifestUrl] = await Promise.all([
      getCachedReadOptions(),
      getCachedManifestUrl(normalizedSourceId),
    ]);
    const source = await getCachedSource(normalizedSourceId, manifestUrl);

    // Fetch data directly on the server with cache!
    const [loadedDetail, chapterResult] = await Promise.all([
      getCachedSourceDetail(normalizedSourceId, mangaId, manifestUrl, readOptions),
      loadSourceChapters(source, mangaId, readOptions).then((items) => ({ items, error: undefined as string | undefined })).catch((error: unknown) => {
        const classified = SourceError.classify(error, normalizedSourceId, "chapters");
        const sourceName = getSourceMetadata(normalizedSourceId)?.name ?? "sumber ini";
        return { items: [], error: formatChapterLoadError(classified, sourceName) };
      }),
    ]);
    detail = loadedDetail;
    chapters = chapterResult.items;
    chapterLoadError = chapterResult.error;

    if (!detail || !detail.title) {
      errorState = { type: "not_found" };
    }
  } catch (error) {
    console.error("Failed to load manga details", error);
    const errString = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();

    if (SourceError.classify(error, normalizedSourceId, "detail").code === "CONTENT_RESTRICTED") {
      errorState = { type: "content_restricted" };
    } else if (errString.includes("source_disabled")) {
      errorState = { type: "disabled" };
    } else if (errString.includes("404") || errString.includes("not found") || errString.includes("tidak ditemukan")) {
      errorState = { type: "not_found" };
    } else {
      const sourceMeta = getSourceMetadata(normalizedSourceId);
      const classified = SourceError.classify(error, normalizedSourceId, "detail");
      const isExplicitlyDead =
        sourceMeta?.status === "unavailable" ||
        sourceMeta?.status === "in-fix" ||
        errString.includes("source is disabled") ||
        errString.includes("source not found");

      if (isExplicitlyDead) {
        errorState = {
          type: "dead",
          recoveryHealth: { status: "BROKEN", errorCode: classified.code, message: classified.message },
        };
      } else if (classified.code === "RATE_LIMITED") {
        errorState = {
          type: "dead",
          recoveryHealth: { status: "RATE_LIMITED", errorCode: classified.code, message: classified.message },
        };
      } else if (["UPSTREAM_TIMEOUT", "UPSTREAM_BLOCKED"].includes(classified.code)) {
        errorState = {
          type: "dead",
          recoveryHealth: { status: "DEGRADED", errorCode: classified.code, message: classified.message },
        };
      } else if (
        ["SOURCE_DOWN", "DOMAIN_CHANGED", "ROUTE_CHANGED", "PARSER_BROKEN", "SCHEMA_CHANGED", "DECRYPT_FAILURE"].includes(classified.code)
      ) {
        errorState = {
          type: "dead",
          recoveryHealth: { status: "BROKEN", errorCode: classified.code, message: classified.message },
        };
      } else {
        errorState = {
          type: "network_error",
          message: classified.message,
        };
      }
    }
  }

  if (errorState || !detail || !chapters) {
    if (errorState?.type === "dead") {
      return <DeadSourceRecovery sourceId={normalizedSourceId} mangaId={mangaId} health={errorState.recoveryHealth} />;
    }
    return (
      <MangaDetailErrorState
        sourceId={normalizedSourceId}
        mangaId={mangaId}
        type={errorState?.type || "not_found"}
        message={errorState?.message}
      />
    );
  }

  const metadataReference = await loadMangaUpdatesReference(normalizedSourceId, detail);
  return (
    <MangaDetailView
      sourceId={normalizedSourceId}
      mangaId={mangaId}
      detail={detail}
      chapters={chapters}
      chapterLoadError={chapterLoadError}
      metadataReference={metadataReference ?? undefined}
    />
  );
}
