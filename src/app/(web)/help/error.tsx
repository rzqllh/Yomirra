"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states/error-state";

export default function HelpError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Help route error", {
      digest: error.digest ?? null,
      name: error.name,
    });
  }, [error.digest, error.name]);

  return (
    <ErrorState
      title="Pusat bantuan belum bisa dimuat"
      description="Halaman pusat bantuan mengalami kendala. Coba lagi beberapa saat lagi."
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
