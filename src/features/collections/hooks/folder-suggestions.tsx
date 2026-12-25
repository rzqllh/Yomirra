"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiClient } from "@/shared/api-client";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { captureFolderOwner, folderCandidates, folderTags } from "@/shared/lib/folder-suggestions";
import { libraryItemKey } from "@/shared/lib/library-identity";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useLibraryStore } from "@/shared/store/library-store";
import type { Collection } from "@/shared/types/collection";

interface Checklist {
  folder: Collection;
  matches: { key: string; title: string; rationale: string }[];
  seeds: string[];
  current: () => boolean;
}

export function useFolderSuggestions() {
  const [list, setList] = useState<Checklist | null>(null);
  const classification = useNsfwSourceIds();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function suggest(folder: Collection) {
    request.current?.abort();
    setList(null);
    if (classification.status !== "KNOWN") return;
    const controller = new AbortController();
    request.current = controller;
    const sameOwner = captureFolderOwner();
    if (!sameOwner) return;
    const current = () => !controller.signal.aborted && sameOwner() && useCollectionStore.getState().collections.some(
        (c) => c.id === folder.id && c.name === folder.name);
    try {
      const { items, keys } = folderCandidates(useLibraryStore.getState().items, (item) => {
        const source = dynamicSourceRegistry.get(item.sourceId) ?? getSourceMetadata(item.sourceId);
        return !source || source.isNsfw === true || classification.ids.has(item.sourceId) ||
          useCollectionStore.getState().getMemberships(libraryItemKey(item)).includes(folder.id);
      });
      if (!items.length) return;
      const response = await apiClient.suggestFolder({ folderName: folder.name, items }, controller.signal);
      if (!current() || !response.ok) return;
      const saved = useLibraryStore.getState().items;
      const matches = response.suggestions.flatMap(({ id, rationale }) => {
        const key = keys.get(id);
        const item = key && saved[key];
        return key && item && !item.isNsfw && item.isBookmarked !== false
          ? [{ key, title: item.title, rationale }] : [];
      });
      if (matches.length) setList({ folder, matches, seeds: folderTags(response.folderSeedTags), current });
    } catch {
      // A failed suggestion never interrupts the already completed folder creation.
      return;
    }
  }

  return { suggest, dialog: list && <FolderChecklist key={list.folder.id} list={list} close={() => setList(null)} /> };
}

function FolderChecklist({ list, close }: { list: Checklist; close: () => void }) {
  const { folder, matches, seeds, current } = list;
  const [selected, setSelected] = useState(() => new Set(matches.map((item) => item.key)));
  const [automatic, setAutomatic] = useState(false);
  const folders = useCollectionStore((s) => s.collections);
  if (!folders.some((c) => c.id === folder.id) || !current()) return null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent onCloseAutoFocus={(event) => {
        event.preventDefault();
        // The create form has already unmounted. Wait for Radix to release its focus trap.
        requestAnimationFrame(() => {
          if (!current() || document.querySelector('[role="dialog"][data-state="open"]')) return;
          const triggers = document.querySelectorAll<HTMLButtonElement>("button[data-folder-trigger]");
          Array.from(triggers).find((trigger) => trigger.getClientRects().length)?.focus();
        });
      }}>
        <DialogHeader className="pr-9">
          <DialogTitle>Ditemukan {matches.length} judul yang cocok dengan folder ini</DialogTitle>
          <DialogDescription className="wrap-anywhere">Pilih komik untuk ditambahkan ke “{folder.name}”.</DialogDescription>
        </DialogHeader>
        <div className="min-h-20 space-y-2 overflow-y-auto p-1">
          {matches.map(({ key, title, rationale }) => (
            <label key={key} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-surface-hover focus-within:ring-2 focus-within:ring-accent">
              <input type="checkbox" checked={selected.has(key)} onChange={(event) => {
                const next = new Set(selected);
                if (event.target.checked) next.add(key);
                else next.delete(key);
                setSelected(next);
              }} />
              <span className="min-w-0">
                <span className="block wrap-anywhere text-sm font-bold">{title}</span>
                <span className="block truncate text-xs text-text-secondary" title={rationale}>{rationale}</span>
              </span>
            </label>
          ))}
        </div>
        {seeds.length > 0 && (
          <label className="flex items-center gap-2 text-sm focus-within:ring-2 focus-within:ring-accent">
            <input type="checkbox" checked={automatic} onChange={(event) => setAutomatic(event.target.checked)} />
            Auto-suggest untuk bookmark baru
          </label>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Lewati</Button>
          <Button variant="primary" disabled={!selected.size} onClick={() => {
            if (current()) useCollectionStore.getState().applyFolderSuggestions(folder.id, [...selected], automatic ? seeds : []);
            close();
          }}>Tambahkan ({selected.size})</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
