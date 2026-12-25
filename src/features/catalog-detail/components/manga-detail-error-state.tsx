"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { WarningCircle, ArrowClockwise, ArrowLeft, MagnifyingGlass, HardDrives } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/chrome/header";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import Link from "next/link";
import { ReadingUnavailable } from "@/components/komik/reading-unavailable";

interface MangaDetailErrorStateProps {
  sourceId: string;
  mangaId: string;
  type: "not_found" | "network_error" | "disabled" | "content_restricted";
  message?: string;
}

export function MangaDetailErrorState({
  sourceId,
  mangaId,
  type,
}: MangaDetailErrorStateProps) {
  const router = useRouter();
  const [isRetrying, startRetry] = React.useTransition();

  const sourceMeta = getSourceMetadata(sourceId);
  const sourceName = sourceMeta?.name ?? "sumber ini";

  const handleRetry = () => {
    startRetry(() => {
      router.refresh();
    });
  };

  const isNotFound = type === "not_found";
  const isDisabled = type === "disabled";
  if (type === "content_restricted") return <ReadingUnavailable />;

  const title = isDisabled
    ? `Sumber "${sourceName}" dinonaktifkan`
    : isNotFound
    ? "Komik tidak ditemukan"
    : `Belum bisa terhubung ke ${sourceName}`;

  const description = isDisabled
    ? "Sumber ini sedang dinonaktifkan. Aktifkan kembali dari halaman Sumber untuk membaca komik ini."
    : isNotFound
    ? `Komik ini tidak ditemukan di ${sourceName}. Kamu bisa mencarinya di sumber lain.`
    : `${sourceName} sedang tidak dapat digunakan saat ini. Kamu bisa mencoba lagi atau mencari komik ini di sumber lain.`;

  return (
    <div className="min-h-screen flex flex-col w-full relative pb-24">
      <div className="md:hidden">
        <div className="px-4 pt-[calc(var(--mobile-header-height,56px)+var(--safe-top,0px)+16px)] md:px-8 md:pt-8">
          <PageHeader title={title} showBack headingOwner="content" />
        </div>
      </div>

      <div className="w-full max-w-lg mx-auto px-4 pt-16 md:pt-24 flex flex-col items-center">
        <div className="w-full bg-surface-raised border border-border-subtle rounded-xl p-6 md:p-8 shadow-sm flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-full bg-accent-dim text-accent flex items-center justify-center mb-4">
            {isDisabled ? (
              <HardDrives size={28} weight="regular" />
            ) : isNotFound ? (
              <MagnifyingGlass size={28} weight="regular" />
            ) : (
              <WarningCircle size={28} weight="regular" className="text-semantic-warning" />
            )}
          </div>

          <h1 className="text-xl md:text-2xl font-bold text-text-primary mb-2">
            {title}
          </h1>

          <p className="text-sm text-text-muted leading-relaxed mb-6 max-w-sm">
            {description}
          </p>

          <div className="flex flex-col sm:flex-row gap-3 w-full justify-center">
            {isDisabled ? (
              <Button asChild variant="primary" className="gap-2 w-full sm:w-auto min-h-11 font-bold">
                <Link href="/sources">
                  <HardDrives size={18} weight="regular" />
                  Buka Sumber
                </Link>
              </Button>
            ) : isNotFound ? (
              <Button asChild variant="primary" className="gap-2 w-full sm:w-auto min-h-11 font-bold">
                <Link href={`/search?q=${encodeURIComponent(mangaId.replace(/[-_]/g, ' '))}`}>
                  <MagnifyingGlass size={18} weight="regular" />
                  Cari di Sumber Lain
                </Link>
              </Button>
            ) : (
              <>
                <Button
                  variant="primary"
                  onClick={handleRetry}
                  loading={isRetrying}
                  className="gap-2 w-full sm:w-auto min-h-11 font-bold"
                >
                  <ArrowClockwise size={18} weight="regular" />
                  Coba Lagi
                </Button>
                <Button asChild variant="outline" className="gap-2 w-full sm:w-auto min-h-11">
                  <Link href={`/search?q=${encodeURIComponent(mangaId.replace(/[-_]/g, ' '))}`}>
                    <MagnifyingGlass size={18} weight="regular" />
                    Cari di Sumber Lain
                  </Link>
                </Button>
              </>
            )}

            <Button
              variant="outline"
              onClick={() => router.back()}
              className="gap-2 w-full sm:w-auto min-h-11"
            >
              <ArrowLeft size={18} />
              Kembali
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
