import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useVerifiedSourceGroup } from "../use-verified-source-group";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { canonicalPairKey, createEmptyLibraryIdentityOverlay } from "@/shared/lib/library-identity-overlay";

const a = { sourceId: "komiku", mangaId: "a" };
const b = { sourceId: "shinigami", mangaId: "b" };
const c = { sourceId: "mangadex", mangaId: "c" };
const t = new Date().toISOString();
const saved = (ref: typeof a, canonicalWorkId: string) => ({ ...ref, id: ref.mangaId, title: "Work", addedAt: t, updatedAt: t, canonicalWorkId });

beforeEach(() => {
  useLibraryStore.setState({ items: {} });
  useHistoryStore.setState({ items: {} });
  useLibraryIdentityStore.setState({ overlay: createEmptyLibraryIdentityOverlay() });
});

describe("source picker authoritative discovery isolation", () => {
  it("does not expose conflicting canonical work ids through a synthetic bridge", () => {
    useLibraryStore.setState({ items: { a: saved(a,"one"), b: saved(b,"two") } });
    const { result } = renderHook(() => useVerifiedSourceGroup(a.sourceId, a.mangaId, [a,b,c]));
    expect(result.current?.sourceBindings).toEqual([a]);
  });
  it.each(["notSamePairs", "splitPairs"] as const)("does not bypass a non-anchor %s decision", key => {
    const pairKey = canonicalPairKey(b,c);
    useLibraryIdentityStore.setState({ overlay: { ...createEmptyLibraryIdentityOverlay(), [key]: { [pairKey]: { pairKey, a: b, b: c, createdAt: t } } } });
    const { result } = renderHook(() => useVerifiedSourceGroup(a.sourceId, a.mangaId, [a,b,c]));
    expect(result.current?.sourceBindings).toEqual([a]);
  });
});
