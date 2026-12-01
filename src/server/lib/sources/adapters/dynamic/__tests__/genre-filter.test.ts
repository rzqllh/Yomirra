import { afterEach, describe, expect, it, vi } from "vitest";
import { DynamicSourceAdapter } from "../index";
import * as outbound from "../../../../security/outbound-policy";

const adapter = () => new DynamicSourceAdapter({
  id: "test-dynamic", name: "Test", lang: "en", version: "1", nsfw: false,
  baseUrl: "https://example.com", capabilities: ["search", "filters"],
  endpoints: { search: "/search?q={q}&page={page}", filters: "/filters" },
});
const row = (id: string, genres?: string[]) => ({ id, title: id, coverUrl: "", ...(genres ? { genres } : {}) });
const taxonomy = { genres: [{ id: "1", name: "Action" }, { id: "2", name: "Romance" }, { id: "3", name: "Comedy" }], formats: [], statuses: [], sorts: [] };
afterEach(() => vi.restoreAllMocks());

describe("dynamic genre operators", () => {
  it.each([
    ["AND", "OR", []],
    ["AND", "AND", ["both"]],
    ["OR", "OR", ["only-action"]],
    ["OR", "AND", ["only-action", "both"]],
  ] as const)("evaluates %s / %s from listing taxonomy", async (includeMode, excludeMode, expected) => {
    const spy = vi.spyOn(outbound, "safeFetch").mockImplementation(async url => {
      const payload = String(url).endsWith("/filters") ? taxonomy : {
        mangas: [row("only-action", ["Action"]), row("both", ["1", "2"]), row("all", ["1", "2", "3"]), row("unknown")],
        hasNextPage: true,
      };
      return new Response(JSON.stringify(payload));
    });
    const result = await adapter().search("", 2, {
      "genre[]": ["1", "2", "-2", "-3"], genreIncludeMode: includeMode, genreExcludeMode: excludeMode,
    });
    expect(result.mangas.map(item => item.id)).toEqual(expected);
    expect(result.partial).toBe(true);
    expect(result.hasNextPage).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls.map(args => String(args[0]))).toContain("https://example.com/search?q=&page=2");
  });

  it("does not treat an unmapped provider tag as a verified absence", async () => {
    vi.spyOn(outbound, "safeFetch").mockImplementation(async url => new Response(JSON.stringify(
      String(url).endsWith("/filters") ? taxonomy : { mangas: [row("ambiguous", ["Unknown label"])], hasNextPage: false }
    )));
    expect(await adapter().search("", 1, { "genre[]": ["-1"] })).toMatchObject({ mangas: [], partial: true });
  });
});
