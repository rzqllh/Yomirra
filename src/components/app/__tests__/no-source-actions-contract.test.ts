import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), "utf-8");

describe("no-source empty state actions", () => {
  it("points every no-source empty state to source management", () => {
    const home = read("src/app/(web)/(home)/page.tsx");
    const popular = read("src/features/popular/components/popular-page-view.tsx");
    const search = read("src/features/search/components/search-results.tsx");

    for (const surface of [home, popular, search]) {
      expect(surface).toContain("Kelola sumber");
      expect(surface).toContain('href="/sources"');
    }
  });

  it("gives the initial search empty state a clean next action", () => {
    const search = read("src/features/search/components/search-results.tsx");

    expect(search).toContain("Jelajahi komik");
    expect(search).toContain('href="/library"');
  });
});
