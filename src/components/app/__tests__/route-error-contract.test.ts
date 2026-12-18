import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), "utf-8");

const routeErrorFiles = [
  "src/app/(web)/search/error.tsx",
  "src/app/(web)/library/error.tsx",
  "src/app/(web)/bookmark/error.tsx",
  "src/app/(web)/popular/error.tsx",
  "src/app/(web)/sources/error.tsx",
  "src/app/(web)/sources/[sourceId]/error.tsx",
  "src/app/(web)/settings/error.tsx",
  "src/app/(web)/updates/error.tsx",
  "src/app/(web)/downloads/error.tsx",
  "src/app/(web)/account/error.tsx",
  "src/app/(web)/catalog/error.tsx",
  "src/app/(web)/catalog/observed/error.tsx",
  "src/app/(web)/catalog/metadata/[workId]/error.tsx",
  "src/app/(web)/catalog/saved/[savedTitleId]/error.tsx",
  "src/app/(web)/catalog/work/[workId]/error.tsx",
  "src/app/(web)/admin/error.tsx",
  "src/app/(web)/help/error.tsx",
];

describe("route error boundaries", () => {
  it.each(routeErrorFiles)("%s wires ErrorState with safe retry logging", (file) => {
    const source = read(file);

    expect(source).toContain('"use client"');
    expect(source).toContain("ErrorState");
    expect(source).toContain("onRetry={() => reset()}");
    expect(source).toContain("digest: error.digest ?? null");
    expect(source).toContain("name: error.name");
    expect(source).not.toContain("error.message");
  });

  it("keeps existing nested manga and reader boundaries in place", () => {
    const mangaError = read("src/app/(web)/manga/[sourceId]/[mangaId]/error.tsx");
    const readerError = read(
      "src/app/(web)/manga/[sourceId]/[mangaId]/read/[chapterId]/error.tsx"
    );

    expect(mangaError).toContain("MangaDetailError");
    expect(readerError).toContain("ReaderError");
  });
});
