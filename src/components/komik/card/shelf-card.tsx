"use client";

import * as React from "react";
import { MangaCard } from "./manga-card";
import type { BaseCardProps, WorkIdentityMenuActions } from "./types";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import type { MangaUpdateItem } from "@/shared/types/update";

export interface ShelfCardProps extends BaseCardProps {
  showSourceBadge?: boolean;
  savedLibraryCard?: boolean;
  savedChapterUpdates?: MangaUpdateItem[];
  sourceBindings?: SourceBinding[];
  canonicalDetailHref?: string;
  showBookmarkAction?: boolean;
  index?: number;
  animateReveal?: boolean;
  className?: string;
  workIdentityActions?: WorkIdentityMenuActions;
}

export function ShelfCard(props: ShelfCardProps) {
  return <MangaCard variant="discovery" viewMode="grid" {...props} />;
}
