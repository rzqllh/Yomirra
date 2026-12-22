"use client";

import { useEffect } from "react";
import Link from "next/link";
import { WarningCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/states/empty-state";

export default function MangaDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Manga Detail Error:", error);
  }, [error]);

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-surface-base p-4">
      <EmptyState
        icon={<WarningCircle size={48} weight="duotone" className="text-semantic-error" />}
        title="Detail komik belum bisa dimuat"
        description="Sumber komik tidak merespons saat ini. Coba muat ulang halaman atau cari sumber lain untuk membaca komik ini."
        action={
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <Button onClick={() => reset()} variant="primary" className="min-h-11 px-5 font-semibold">
              Coba lagi
            </Button>
            <Button asChild variant="outline" className="min-h-11 px-5 font-semibold">
              <Link href="/search">Cari komik lain</Link>
            </Button>
          </div>
        }
      />
    </div>
  );
}
