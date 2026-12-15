import { describe, it, expect } from "vitest";
import {
  extractChapterNumber,
  mapChapterProgress,
  findChapterByNumber,
  type SourceChapterList,
} from "../chapter-parser";

describe("extractChapterNumber", () => {
  it("parses integer chapters", () => {
    expect(extractChapterNumber("Chapter 42")).toBe(42);
    expect(extractChapterNumber("Ch. 100")).toBe(100);
    expect(extractChapterNumber("ch 7")).toBe(7);
  });

  it("parses decimal chapters", () => {
    expect(extractChapterNumber("Chapter 12.5")).toBe(12.5);
    expect(extractChapterNumber("Ch.3.1")).toBe(3.1);
  });

  it("parses chapters without prefix", () => {
    expect(extractChapterNumber("042")).toBe(42);
    expect(extractChapterNumber("7")).toBe(7);
  });

  it("returns null for unparseable strings", () => {
    expect(extractChapterNumber("Extra Chapter")).toBeNull();
    expect(extractChapterNumber("Omake")).toBeNull();
    expect(extractChapterNumber("")).toBeNull();
  });

  it("handles abbreviated formats", () => {
    expect(extractChapterNumber("Chap 15")).toBe(15);
  });
});

describe("findChapterByNumber", () => {
  const chapters: SourceChapterList = [
    { chapterId: "ch1", title: "Chapter 1", chapterNumber: 1 },
    { chapterId: "ch12", title: "Chapter 12", chapterNumber: 12 },
    { chapterId: "ch12-5", title: "Chapter 12.5", chapterNumber: 12.5 },
    { chapterId: "ch100", title: "Chapter 100", chapterNumber: 100 },
  ];

  it("finds exact chapter", () => {
    const result = findChapterByNumber(12, chapters);
    expect(result?.chapterId).toBe("ch12");
  });

  it("finds decimal chapter", () => {
    const result = findChapterByNumber(12.5, chapters);
    expect(result?.chapterId).toBe("ch12-5");
  });

  it("returns null when not found", () => {
    const result = findChapterByNumber(99, chapters);
    expect(result).toBeNull();
  });
});

describe("mapChapterProgress", () => {
  const targetChapters: SourceChapterList = [
    { chapterId: "t1", title: "Chapter 1", chapterNumber: 1 },
    { chapterId: "t5", title: "Chapter 5", chapterNumber: 5 },
    { chapterId: "t10", title: "Chapter 10", chapterNumber: 10 },
    { chapterId: "t11", title: "Chapter 11", chapterNumber: 11 },
    { chapterId: "t20", title: "Chapter 20", chapterNumber: 20 },
  ];

  it("returns EXACT for exact chapter number match", () => {
    const result = mapChapterProgress("Chapter 10", targetChapters);
    expect(result.type).toBe("EXACT");
    if (result.type === "EXACT") {
      expect(result.chapterNumber).toBe(10);
      expect(result.targetChapterId).toBe("t10");
    }
  });

  it("returns UNMAPPED for extra chapters that have no number", () => {
    const result = mapChapterProgress("Extra Chapter", targetChapters);
    expect(result.type).toBe("UNMAPPED");
    if (result.type === "UNMAPPED") {
      expect(result.chapterNumber).toBeNull();
    }
  });

  it("returns UNMAPPED when chapter number not in target list and delta > threshold", () => {
    // Chapter 50 doesn't exist in list of 20 chapters — delta too large
    const result = mapChapterProgress("Chapter 50", targetChapters);
    expect(result.type).toBe("UNMAPPED");
  });

  it("returns PROBABLE when chapter is close but not exact", () => {
    // Chapter 9 is closest to Chapter 10 (delta 1)
    const smallList: SourceChapterList = [
      { chapterId: "t10", title: "Chapter 10", chapterNumber: 10 },
    ];
    const result = mapChapterProgress("Chapter 9", smallList);
    expect(result.type).toBe("PROBABLE");
    if (result.type === "PROBABLE") {
      expect(result.delta).toBe(1);
    }
  });

  it("never jumps forward automatically and provides nearest lower safe candidate", () => {
    // User progress is 57.5, target source only has 57, 58
    const splitChapters: SourceChapterList = [
      { chapterId: "ch-57", title: "Chapter 57", chapterNumber: 57 },
      { chapterId: "ch-58", title: "Chapter 58", chapterNumber: 58 },
    ];
    const result = mapChapterProgress(57.5, splitChapters);
    // Because 57 and 58 are both within PROBABLE_TOLERANCE (0.5), it is AMBIGUOUS
    expect(result.type).toBe("AMBIGUOUS");
    expect(result.nearestSafeCandidate).toBeDefined();
    expect(result.nearestSafeCandidate?.chapterNumber).toBe(57);
    expect(result.nearestSafeCandidate?.chapterId).toBe("ch-57");
  });

  it("handles exact volume and chapter matching", () => {
    const multiVolChapters: SourceChapterList = [
      { chapterId: "v1-c14", title: "Vol. 1 Chapter 14", chapterNumber: 14, volume: 1 },
      { chapterId: "v2-c14", title: "Vol. 2 Chapter 14", chapterNumber: 14, volume: 2 },
    ];
    const result = mapChapterProgress("Vol. 2 Ch. 14", multiVolChapters);
    expect(result.type).toBe("EXACT");
    if (result.type === "EXACT") {
      expect(result.targetChapterId).toBe("v2-c14");
    }
  });

  it("ignores comic IDs inside compound {comicId}::{chapterId} tokens", () => {
    expect(extractChapterNumber("515214::565688")).toBeNull();
    expect(extractChapterNumber("45959%3A%3A488541")).toBeNull();
    expect(extractChapterNumber("komiku-ii::515214::565688")).toBeNull();
    expect(extractChapterNumber("Part 1 :: Chapter 5")).toBe(5);
  });
});

