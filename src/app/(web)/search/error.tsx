"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states/error-state";

export default function SearchError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Search route error", {
      digest: error.digest ?? null,
      name: error.name,
    });
  }, [error.digest, error.name]);

  return (
    <ErrorState
      title="Pencarian belum bisa dimuat"
      description="Halaman pencarian mengalami kendala. Coba lagi atau jelajahi komik dari halaman lain."
      onRetry={() => reset()}
      className="min-h-screen bg-surface-base"
      action={
        <Button asChild variant="outline">
          <Link href="/library">Jelajahi komik</Link>
        </Button>
      }
    />
  );
}
