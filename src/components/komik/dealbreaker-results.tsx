"use client";

import Link from "next/link";
import { useState, type ReactElement } from "react";
import { Eye, EyeSlash } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { matchesDealbreaker, type DiscoveryMetadata } from "@/shared/lib/dealbreakers";
import { useSettingsStore } from "@/shared/store/settings-store";

function BlurredResult({ children }: { children: ReactElement }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <div className="relative min-w-0 overflow-hidden rounded-xl">
      <Button type="button" size="sm" variant="secondary" aria-expanded={revealed}
        className={revealed ? "mb-2" : "absolute inset-0 z-10 m-auto max-w-full"}
        onClick={() => setRevealed(!revealed)}>
        {revealed ? <EyeSlash aria-hidden /> : <Eye aria-hidden />}
        {revealed ? "Buramkan lagi" : "Tampilkan"}
      </Button>
      <div inert={!revealed} aria-hidden={!revealed} className={revealed ? undefined : "select-none blur-lg"}>
        {children}
      </div>
    </div>
  );
}

// Filter only after retrieval. A locally hidden page must never trigger a title rescue.
export function useDealbreakers() {
  const blacklist = useSettingsStore((s) => s.dealbreakerBlacklist);
  return function filter<T>(rows: T[], metadata: (row: T) => DiscoveryMetadata | undefined) {
    const matches = (row: T) => matchesDealbreaker(metadata(row), blacklist.tags);
    const items = blacklist?.mode === "hide" && blacklist.tags.length
      ? rows.filter((row) => !matches(row)) : rows;
    const hidden = rows.length - items.length;
    return {
      items,
      notice: hidden > 0 && (
        <p role="status" className="my-2 text-sm text-text-secondary">
          {hidden} komik disembunyikan.{" "}
          <Link className="text-accent underline focus-visible:outline-2" href="/settings#tema-dihindari">
            Atur tema
          </Link>
        </p>
      ),
      protect: (row: T, card: ReactElement) => blacklist?.mode === "blur" && matches(row)
        ? <BlurredResult key={card.key}>{card}</BlurredResult> : card,
    };
  };
}
