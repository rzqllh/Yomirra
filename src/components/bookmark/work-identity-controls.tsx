"use client";

import * as React from "react";
import type { CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { WorkSourceSheet, type WorkSourceOption } from "./work-source-sheet";
import { WorkMergeSheet } from "./work-merge-sheet";
import type { useLibraryIdentityActions } from "@/shared/hooks/use-library-identity-actions";

export interface ManagedWorkTarget {
  title: string;
  sourceBindings: readonly CanonicalSourceIdentity[];
  canonicalWorkId?: string;
  sources: WorkSourceOption[];
}

export interface MergeSourceTarget {
  title: string;
  sourceBindings: readonly CanonicalSourceIdentity[];
  preferredPrimary?: CanonicalSourceIdentity;
  canonicalWorkId?: string;
}

export interface WorkIdentitySheetsProps {
  managingWork: ManagedWorkTarget | null;
  onCloseManage: () => void;
  mergingWork: MergeSourceTarget | null;
  onCloseMerge: () => void;
  actions: ReturnType<typeof useLibraryIdentityActions>;
}

export function WorkIdentitySheets({
  managingWork,
  onCloseManage,
  mergingWork,
  onCloseMerge,
  actions,
}: WorkIdentitySheetsProps) {
  const mergeTargets = React.useMemo(
    () =>
      mergingWork
        ? actions.buildMergeTargetsFor(mergingWork.sourceBindings, mergingWork.canonicalWorkId)
        : [],
    [mergingWork, actions]
  );

  return (
    <>
      {managingWork && (
        <WorkSourceSheet
          open={Boolean(managingWork)}
          onOpenChange={(open) => {
            if (!open) onCloseManage();
          }}
          title={managingWork.title}
          sources={managingWork.sources}
          onSetPrimary={(option) => {
            void actions.handleSetPrimary(managingWork.sourceBindings, {
              sourceId: option.sourceId,
              mangaId: option.mangaId,
            });
            onCloseManage();
          }}
          onSplitSource={
            managingWork.sources.length > 1
              ? (option) => {
                  void actions.handleSplitSource(managingWork.sourceBindings, {
                    sourceId: option.sourceId,
                    mangaId: option.mangaId,
                  });
                  onCloseManage();
                }
              : undefined
          }
        />
      )}

      {mergingWork && (
        <WorkMergeSheet
          open={Boolean(mergingWork)}
          onOpenChange={(open) => {
            if (!open) onCloseMerge();
          }}
          sourceTitle={mergingWork.title}
          targets={mergeTargets}
          origin={mergingWork.sourceBindings}
          onConfirmMerge={(targetGroupKey, primary) => {
            const target = mergeTargets.find((t) => t.groupKey === targetGroupKey);
            if (!target) return;
            void actions.handleMergeWorks(
              mergingWork.sourceBindings,
              target.sourceBindings,
              primary ?? mergingWork.preferredPrimary ?? mergingWork.sourceBindings[0],
              `Gabungkan ${mergingWork.title}`
            );
          }}
        />
      )}
    </>
  );
}
