"use client";

import { ArrowLeft, ArrowRight, PushPin } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { useCollectionStore } from "@/shared/store/collection-store";
import type { Collection } from "@/shared/types/collection";

export function moveFolder(folders: Collection[], id: string, target: string) {
  const from = folders.findIndex((folder) => folder.id === id);
  const to = folders.findIndex((folder) => folder.id === target);
  if (from < 0 || to < 0 || from === to || !!folders[from].pinned !== !!folders[to].pinned) return;
  const ids = folders.map((folder) => folder.id);
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  useCollectionStore.getState().reorderCollections(ids);
}

export function FolderOrderControls({ folders, folder }: { folders: Collection[]; folder: Collection }) {
  const index = folders.findIndex((entry) => entry.id === folder.id);
  function pin() {
    const updated = { ...folder, pinned: !folder.pinned, updatedAt: new Date().toISOString() };
    const sorted = folders.map((entry) => entry.id === folder.id ? updated : entry)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    useCollectionStore.getState().applyOperations([
      { type: "upsertCollection", collection: updated },
      { type: "reorderCollections", ids: sorted.map((entry) => entry.id) },
    ]);
  }
  return (
    <>
      <Button variant="outline" size="icon" onClick={pin} aria-pressed={!!folder.pinned}
        aria-label={`Sematkan ${folder.name}`}>
        <PushPin size={16} weight={folder.pinned ? "fill" : "regular"} />
      </Button>
      {[-1, 1].map((step) => {
        const next = folders[index + step];
        return (
          <Button key={step} size="icon" variant="outline" disabled={!next || !!next.pinned !== !!folder.pinned}
            aria-label={`Geser ${folder.name} ke ${step < 0 ? "kiri" : "kanan"}`}
            onClick={() => moveFolder(folders, folder.id, next.id)}>
            {step < 0 ? <ArrowLeft size={16} /> : <ArrowRight size={16} />}
          </Button>
        );
      })}
    </>
  );
}
