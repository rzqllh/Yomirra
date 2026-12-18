"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states/error-state";

export default function SourceDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Source detail route error", {
      digest: error.digest ?? null,
      name: error.name,
    });
  }, [error.digest, error.name]);

  return (
    <ErrorState
      title="Detail sumber belum bisa dimuat"
      description="Halaman sumber ini mengalami kendala. Coba lagi atau kembali ke daftar sumber."
      onRetry={() => reset()}
      className="min-h-screen bg-surface-base"
      action={
        <Button asChild variant="outline">
          <Link href="/sources">Kembali ke daftar sumber</Link>
        </Button>
      }
    />
  );
}
