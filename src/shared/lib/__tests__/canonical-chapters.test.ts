import { describe, expect, it, vi } from "vitest";
import {
  groupCanonicalChapters,
  orderChapterBindings,
  resolveChapterReadingBinding,
  type CanonicalChapterBinding,
} from "../canonical-chapters";
import { getReaderHref } from "../routes";

const first: CanonicalChapterBinding = { sourceId: "a", mangaId: "workA", chapterId: "chapter-1", language: "id", label: "Chapter 1", date: "" };
const second: CanonicalChapterBinding = { ...first, sourceId: "b", mangaId: "workB" };
const english: CanonicalChapterBinding = { ...first, sourceId: "c", mangaId: "workC", language: "en" };
const unknown: CanonicalChapterBinding = { ...first, sourceId: "d", mangaId: "workD", language: undefined };
const evidence = { id: "first", workId: "work", evidence: "reviewed exact translation", language: "id", bindings: [first, second, english, unknown] };

describe("canonical chapter reading bindings", () => {
  it("keeps equal labels and chapter IDs separate without reviewed chapter evidence", () => {
    const chapters = groupCanonicalChapters("work", [first, second, english, unknown]);
    expect(chapters.map(chapter => chapter.bindings.length)).toEqual([1, 1, 1, 1]);
  });

  it("keeps other languages, unknown languages, conflicting reviews and other works isolated", () => {
    const chapters = groupCanonicalChapters("work", [first, second, english, unknown], [evidence]);
    expect(chapters[0]).toMatchObject({ verifiedEquivalent: true, bindings: [first, second] });
    expect(chapters.slice(1).map(chapter => chapter.bindings)).toEqual([[english], [unknown]]);
    expect(groupCanonicalChapters("other", [first, second], [evidence])).toHaveLength(2);
    expect(groupCanonicalChapters("work", [first, second], [evidence, { ...evidence }])).toHaveLength(2);
  });

  it("uses explicit then per-work preferences before global language and source order", () => {
    const options = { explicit: "c", preferred: "b", sourceOrder: ["a", "b", "c", "d"], languages: ["id", "en"] };
    expect(orderChapterBindings([first, second, english, unknown], options)).toEqual([english, second, first, unknown]);
  });

  it("checks only verified same-language bindings after explicit opt-in", async () => {
    const [chapter] = groupCanonicalChapters("work", [first, second, english], [evidence]);
    const isReadable = vi.fn(async (binding: CanonicalChapterBinding) => binding.sourceId === "b");
    await expect(resolveChapterReadingBinding(chapter, first, [english, second], false, isReadable)).resolves.toBe(first);
    expect(isReadable).not.toHaveBeenCalled();
    const fallback = await resolveChapterReadingBinding(chapter, first, [english, second], true, isReadable);
    expect(fallback).toBe(second);
    expect(isReadable.mock.calls).toEqual([[first], [second]]);
    expect(getReaderHref(fallback!.sourceId, fallback!.mangaId, fallback!.chapterId)).toBe("/manga/b/workB/read/chapter-1");
    isReadable.mockResolvedValue(false);
    await expect(resolveChapterReadingBinding(chapter, first, [english, second], true, isReadable)).resolves.toBeNull();
  });
});
