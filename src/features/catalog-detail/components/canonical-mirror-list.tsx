"use client";

import Link from "next/link";
import { Books } from "@phosphor-icons/react";
import { getMangaDetailHref } from "@/shared/lib/routes";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import type { CanonicalMirror } from "@/shared/sources/source-types";

interface CanonicalMirrorListProps {
  sourceId: string;
  mangaId: string;
  mirrors?: readonly CanonicalMirror[];
}

function mirrorLabel(mirror: CanonicalMirror): string {
  const name = getSourceMetadata(mirror.sourceId)?.name ?? mirror.sourceId;
  if (!mirror.language || mirror.language === "id") return name;
  return `${name} (${mirror.language})`;
}

/** Canonical mirrors persisted in source_mappings for a series detail. */
export function CanonicalMirrorList({ sourceId, mangaId, mirrors }: CanonicalMirrorListProps) {
  if (!mirrors || mirrors.length === 0) return null;

  return (
    <nav
      aria-label="Sumber lain untuk seri ini"
      data-testid="canonical-mirrors"
      className="mt-2 flex flex-wrap items-center gap-1.5"
    >
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-secondary">
        <Books size={14} aria-hidden="true" />
        Tersedia di
      </span>
      <ul className="flex flex-wrap items-center gap-1.5">
        {mirrors.map((mirror) => {
          const isCurrent = mirror.sourceId === sourceId && mirror.sourceSlug === mangaId;
          const label = mirrorLabel(mirror);
          return (
            <li key={`${mirror.sourceId}:${mirror.sourceSlug}`}>
              {isCurrent ? (
                <span
                  aria-current="page"
                  className="ink-chip ink-chip-compact cursor-default"
                  title={mirror.sourceTitle}
                >
                  {label}
                </span>
              ) : (
                <Link
                  href={getMangaDetailHref(mirror.sourceId, mirror.sourceSlug)}
                  className="ink-chip ink-chip-compact"
                  title={mirror.sourceTitle}
                  aria-label={`Baca ${mirror.sourceTitle || label} di ${label}`}
                >
                  {label}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
