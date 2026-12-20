import { describe, expect, it } from "vitest";
import type { Chapter } from "@/shared/sources/source-types";
import { matchMirrorChapter, mirrorNumber } from "../mirror-switcher";

const chapter = (number: number, patch: Partial<Chapter> = {}): Chapter => ({
  id: "release/" + number, mangaId: "target", date: "", title: "Chapter " + number, number, isLocked: false, ...patch,
});
const match = (number: number, ...candidates: Chapter[]) =>
  matchMirrorChapter(chapter(number, { mangaId: "current" }), "target", candidates);

describe("manual mirror navigation", () => {
  it.each([0, 7, 7.5, 31.125])("prefers exact chapter %s in any order", number => {
    const exact = chapter(number);
    expect(match(number, chapter(number + 0.001), exact, chapter(number + 1)))
      .toEqual({ chapter: exact, number, approximate: false });
  });

  it("uses a strict tolerance of less than a hundredth", () => {
    expect(match(12.5, chapter(12.507))).toMatchObject({ number: 12.507, approximate: false });
    expect(match(12.5, chapter(12.51))).toBeNull();
    expect(match(12.5, chapter(12.49))).toMatchObject({ number: 12.49, approximate: true });
  });

  it("warns for the nearest earlier chapter, never jumps forward", () => {
    expect(match(12.5, chapter(12.6), chapter(10), chapter(12.25), chapter(8)))
      .toMatchObject({ number: 12.25, approximate: true });
    expect(match(12.5, chapter(13))).toBeNull();
  });

  it("matches only the same volume and target series", () => {
    expect(matchMirrorChapter(chapter(5, { volume: "2" }), "target", [
      chapter(5), chapter(5, { volume: "3" }), chapter(5, { mangaId: "wrong", volume: "2" }),
      chapter(4, { title: "Vol. 2 Chapter 4" }),
    ])).toMatchObject({ number: 4, approximate: true });
  });

  it("does not bypass unavailable or ambiguous releases", () => {
    expect(match(5, chapter(5, { isLocked: true }), chapter(4))).toBeNull();
    expect(match(5, chapter(5, { isLocked: undefined }))).toBeNull();
    expect(match(5, chapter(5), chapter(5, { id: "other" }))).toBeNull();
    expect(match(5, chapter(5, { id: " " }))).toBeNull();
  });

  it("uses explicit provider numbering, rejects conflicts and opaque IDs", () => {
    expect(mirrorNumber(chapter(0, { title: "Pembuka" }))).toEqual({ number: 0 });
    expect(mirrorNumber(chapter(1, { title: "Chapter 2" }))).toBeNull();
    expect(mirrorNumber(chapter(1, { chapterNumber: "2" }))).toBeNull();
    expect(mirrorNumber(chapter(1, { title: "Bonus", number: null, id: "chapter-1" }))).toBeNull();
  });
});
