"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states/error-state";

export default function SavedDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Saved detail route error", {
      digest: error.digest ?? null,
      name: error.name,
    });
  }, [error.digest, error.name]);

  return (
    <ErrorState
      title="Detail tersimpan belum bisa dimuat"
      description="Detail komik tersimpan belum bisa ditampilkan. Coba lagi beberapa saat lagi."
      onRetry={() => reset()}
      className="min-h-screen bg-surface-base"
      action={
        <Button asChild variant="outline">
          <Link href="/">Ke Beranda</Link>
        </Button>
      }
    />
  );
}
