import { afterEach, expect, it, vi } from "vitest";
import * as outboundPolicy from "@/server/lib/security/outbound-policy";
import { CustomSourceSchema } from "@/shared/sources/custom-source-schema";
import { DynamicHtmlSourceAdapter } from "../html-adapter";

afterEach(() => vi.restoreAllMocks());

it("limits popular HTML responses and parses entries within the limit", async () => {
  const safeFetch = vi.spyOn(outboundPolicy, "safeFetch").mockResolvedValueOnce(
    new Response(
      '<article><a href="/comics/sample">Sample comic</a><img src="/sample.jpg"></article>',
    ),
  );
  const adapter = new DynamicHtmlSourceAdapter(
    CustomSourceSchema.parse({
      id: "html-test",
      name: "HTML Test",
      baseUrl: "https://example.com",
      selectors: {
        popularPath: "/popular/{page}",
        popularListSelector: "article",
        titleSelector: "a",
      },
    }),
  );

  await expect(adapter.getPopular(1)).resolves.toEqual({
    mangas: [{ id: "comics/sample", title: "Sample comic", coverUrl: "/sample.jpg" }],
    hasNextPage: true,
  });
  expect(safeFetch).toHaveBeenCalledOnce();
  expect(safeFetch).toHaveBeenCalledWith(
    "https://example.com/popular/1",
    expect.objectContaining({ maxSize: 2 * 1024 * 1024 }),
  );
});
