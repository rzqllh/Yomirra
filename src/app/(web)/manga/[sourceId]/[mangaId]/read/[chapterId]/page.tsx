import { comicPreview } from "@/shared/lib/social-preview";
import { Metadata, Viewport } from "next";
import { cache } from "react";
import Link from "next/link";
import { MagnifyingGlass, WarningCircle } from "@phosphor-icons/react/dist/ssr";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { findMangaChapter, getServerReadOptions, loadSourceDetail, loadSourceChapters, loadSourcePages } from "@/server/lib/sources/content-access";
import { ReaderView } from "@/components/reader/reader-view";
import { ReaderShell } from "@/components/reader/reader-shell";
import { EmptyState } from "@/components/states/empty-state";
import { ReadingUnavailable } from "@/components/komik/reading-unavailable";
import { Button } from "@/components/ui/button";
import { getMangaDetailHref, getSafeMangaDetailBackHref } from "@/shared/lib/routes";
import { getManifestUrlFromCookie } from "@/server/lib/sources/server-manifest";
import { SourceError } from "@/server/lib/sources/error";
import { DeadSourceRecovery } from "@/components/komik/dead-source-recovery";
import { signChapterImages } from "@/server/lib/sign-proxy-url";
import { classifyContent, sourceReadScope } from "@/shared/sources/content-policy";
import { getVerifiedReaderFallback } from "@/server/lib/catalog/verified-reader-fallback";
import { getSourceCapabilities } from "@/shared/sources/source-capabilities";
import type { PageItem } from "@/shared/sources/source-types";
import { VerifiedReaderRecovery } from "./verified-reader-recovery";

function isMetadataOutage(error: unknown, sourceId: string) {
  if (!SourceError.isSourceError(error) || error.sourceId !== sourceId || error.message.includes("SECURITY_REJECTED")) return false;
  const status = error.upstreamHttpStatus;
  return (status === undefined || status === 429 || (status >= 500 && status < 600)) &&
    ["SOURCE_DOWN", "UPSTREAM_TIMEOUT", "RATE_LIMITED"].includes(error.code);
}

// React's server-render cache is request scoped, never shared between sessions.
const readerMetadataInputs = cache(async (sourceId: string, mangaId: string) => {
  const readOptions = await getServerReadOptions();
  const manifestUrl = await getManifestUrlFromCookie(sourceId);
  const source = await sourceManager.getSource(sourceId, manifestUrl);
  const metadata = [
    loadSourceDetail(source, mangaId, readOptions),
    loadSourceChapters(source, mangaId, readOptions),
  ] as const;
  return { readOptions, manifestUrl, source, metadata };
});

export async function generateMetadata({ 
  params 
}: { 
  params: Promise<{ sourceId: string; mangaId: string; chapterId: string }> 
}): Promise<Metadata> {
  const rawParams = await params;
  const sourceId = decodeURIComponent(rawParams.sourceId);
  const mangaId = decodeURIComponent(rawParams.mangaId);
  const chapterId = decodeURIComponent(rawParams.chapterId);
  try {
    const { metadata, source, manifestUrl } = await readerMetadataInputs(sourceId, mangaId);
    const [detail, chapters] = await Promise.all(metadata);
    const chapter = chapters.find(c => c.id === chapterId);
    const chapterTitle = chapter?.title?.trim() || (chapter?.number != null ? `Chapter ${chapter.number}` : "Chapter");
    return {
      title: `${chapterTitle} - ${detail.title} - Yomirra`,
      ...(chapter && !source.isNsfw && !manifestUrl
        ? comicPreview(sourceId, mangaId, detail, `Baca ${chapterTitle} dari ${detail.title} di Yomirra.`,
            { id: chapterId, label: chapterTitle }) : {}),
    };
  } catch {
    return { title: "Membaca - Yomirra" };
  }
}

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function ReaderPage({
  params,
  searchParams,
}: {
  params: Promise<{ sourceId: string; mangaId: string; chapterId: string }>;
  searchParams: Promise<{ returnTo?: string | string[]; fallbackLaunch?: string | string[] }>;
}) {
  const rawParams = await params;
  const rawSearchParams = await searchParams;
  const sourceId = decodeURIComponent(rawParams.sourceId);
  const mangaId = decodeURIComponent(rawParams.mangaId);
  const chapterId = decodeURIComponent(rawParams.chapterId);
  const rawReturnTo = Array.isArray(rawSearchParams.returnTo)
    ? rawSearchParams.returnTo[0]
    : rawSearchParams.returnTo;
  const returnTo = getSafeMangaDetailBackHref(rawReturnTo ?? null);
  const detailHref = getMangaDetailHref(sourceId, mangaId, returnTo);
  const current = { sourceId, mangaId, chapterId };
  const fallbackLaunch = rawSearchParams.fallbackLaunch;
  const hasLaunchMarker = typeof fallbackLaunch === "string" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(fallbackLaunch);

  let detail, chapters;
  let recovery: Awaited<ReturnType<typeof getVerifiedReaderFallback>>;
  let initialPages: PageItem[] | null = null;
  let initialAttribution: import("@/shared/types/source").ChapterAttribution | undefined;
  let initialPagesScope: string | undefined;
  try {
    const { readOptions, manifestUrl, source, metadata } = await readerMetadataInputs(sourceId, mangaId);
    initialPagesScope = sourceReadScope(readOptions);
    const { directParentVerification } = getSourceCapabilities(source);
    try {
      [detail, chapters] = await Promise.all(metadata);
    } catch (error) {
      if (hasLaunchMarker && returnTo && rawSearchParams.returnTo === returnTo &&
          source.id === sourceId && !source.isNsfw && !source.isDynamic && !manifestUrl &&
          isMetadataOutage(error, sourceId)) {
        const [detailResult, chaptersResult] = await Promise.allSettled(metadata);
        const safeDetail = detailResult.status === "rejected"
          ? isMetadataOutage(detailResult.reason, sourceId)
          : detailResult.value.id === mangaId && classifyContent(detailResult.value) !== "NSFW";
        const matches = chaptersResult.status === "fulfilled" ? chaptersResult.value.filter(chapter => chapter.id === chapterId) : [];
        const currentChapter = matches[0];
        const validChapter = chaptersResult.status === "rejected"
          ? !directParentVerification && isMetadataOutage(chaptersResult.reason, sourceId)
          : matches.length === 1 && currentChapter.mangaId === mangaId && !currentChapter.isLocked;
        if (safeDetail && validChapter) {
          recovery = await getVerifiedReaderFallback(returnTo, current, currentChapter?.language, "metadata-unavailable");
        }
      }
      throw error;
    }

    // Sources with direct parent verification check the chapter metadata
    // directly, even for scanlations excluded from the display list.
    if (directParentVerification || !findMangaChapter(source.id, chapterId, chapters).isLocked) {
      const pages = loadSourcePages(source, mangaId, chapterId, readOptions).catch(() => null);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 250);
      });
      try {
        const pagesResult = await Promise.race([pages, deadline]);
        if (pagesResult) {
          initialPages = signChapterImages(pagesResult, source.id, mangaId, source.baseUrl, readOptions).pages;
        }
        initialAttribution = pagesResult?.attribution;
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (error) {
    console.error("Failed to load reader data:", error);
    const errorText = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    const isNotFound =
      errorText.includes("404") ||
      errorText.includes("not found") ||
      errorText.includes("tidak ditemukan");

    const classified = SourceError.classify(error, sourceId, "chapters");
    if (classified.code === "CONTENT_RESTRICTED") {
      return <ReadingUnavailable />;
    }
    if (!isNotFound && fallbackLaunch === undefined) {
      const recoveryStatus =
        classified.code === "RATE_LIMITED"
          ? "RATE_LIMITED"
          : classified.code === "UPSTREAM_TIMEOUT" ||
              classified.code === "UPSTREAM_BLOCKED" ||
              classified.code === "NOT_CONFIGURED"
            ? "DEGRADED"
            : ["SOURCE_DOWN", "DOMAIN_CHANGED", "ROUTE_CHANGED", "PARSER_BROKEN", "SCHEMA_CHANGED", "DECRYPT_FAILURE"].includes(classified.code)
              ? "BROKEN"
              : null;

      if (recoveryStatus) {
        return (
          <DeadSourceRecovery
            sourceId={sourceId}
            mangaId={mangaId}
            health={{ status: recoveryStatus, errorCode: classified.code, message: classified.message }}
          />
        );
      }
    }

    return (
      <ReaderShell mangaTitle={detail?.title} coverUrl={detail?.coverUrl} chapterTitle="Tidak tersedia" currentChapterId={chapterId} sourceId={sourceId} mangaId={mangaId}>
        {recovery && initialPagesScope && <VerifiedReaderRecovery current={current} fallback={recovery} readScope={initialPagesScope} returnTo={returnTo} />}
        <div className="flex min-h-screen items-center justify-center pt-16">
          <EmptyState
            icon={<WarningCircle size={48} weight="duotone" className="text-text-muted" />}
            title={classified.code === "CONTENT_NOT_FOUND" || classified.code === "CHAPTER_UNAVAILABLE" || isNotFound
              ? "Chapter tidak tersedia"
              : classified.code === "SOURCE_DISABLED" ? "Sumber dinonaktifkan" : "Chapter belum bisa dimuat"}
            description={classified.code === "SOURCE_DISABLED"
              ? "Sumber ini sedang dinonaktifkan oleh pengelola."
              : classified.code === "CONTENT_NOT_FOUND" || classified.code === "CHAPTER_UNAVAILABLE" || isNotFound
                ? "Chapter tidak ditemukan atau belum tersedia dari sumber ini."
                : classified.code === "RATE_LIMITED"
                  ? "Sumber sedang membatasi permintaan. Coba kembali nanti."
                  : "Chapter belum bisa dimuat dari sumber ini. Progres baca tetap tersimpan."}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2">
                <Button asChild variant="outline" className="min-h-11 rounded-sm shadow-sm font-bold">
                  <Link href={detailHref} replace>
                    Kembali ke Detail
                  </Link>
                </Button>
                {classified.code !== "SOURCE_DISABLED" && (
                  <Button asChild variant="primary" className="min-h-11 gap-2 rounded-sm shadow-sm font-bold">
                    <Link href={`/search?q=${encodeURIComponent(detail?.title || mangaId.replace(/[-_]/g, " "))}`}>
                      <MagnifyingGlass size={16} weight="regular" />
                      Cari di sumber lain
                    </Link>
                  </Button>
                )}
              </div>
            }
          />
        </div>
      </ReaderShell>
    );
  }

  const currentChapter = chapters.find(chapter => chapter.id === chapterId);
  const verifiedFallback = currentChapter && !currentChapter.isLocked && currentChapter.mangaId === mangaId
    ? await getVerifiedReaderFallback(returnTo, current, currentChapter.language)
    : undefined;

  return (
    <ReaderView 
      sourceId={sourceId}
      mangaId={mangaId}
      chapterId={chapterId}
      initialDetail={detail}
      initialChapters={chapters}
      initialPages={initialPages}
      initialAttribution={initialAttribution}
      initialPagesScope={initialPagesScope}
      verifiedFallback={verifiedFallback}
      returnTo={returnTo}
    />
  );
}
