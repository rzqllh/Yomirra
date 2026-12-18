import { describe, expect, it } from "vitest";
import { comicPreview, socialPreview } from "../social-preview";
import type { MangaItem } from "@/shared/sources/source-types";

const item: MangaItem = { id: "m/1", title: "Demo", coverUrl: "https://img.example.org/demo.jpg", contentRating: "safe" };
const site = "https://www.yomirra.web.id";

describe("social previews", () => {
  it("shares only the public homepage by default", () => {
    expect(socialPreview().openGraph).toMatchObject({
      url: site + "/", images: [{ url: site + "/social/yomirra.jpg", width: 1200, height: 630 }],
    });
    expect(socialPreview({ path: "/popular" }).twitter).toMatchObject({
      images: [expect.objectContaining({ url: site + "/social/popular.jpg" })],
    });
  });
  it("encodes public work and chapter identifiers without reading state", () => {
    expect(comicPreview("demo", item.id, item, "Info").openGraph).toMatchObject({
      url: site + "/manga/demo/m%2F1", images: [{ url: item.coverUrl }, { url: site + "/social/yomirra.jpg" }],
    });
    const result = comicPreview("demo", item.id, item, "Info", { id: "a/b", label: "Chapter 0" });
    expect(result.openGraph).toMatchObject({ url: site + "/manga/demo/m%2F1/read/a%2Fb", title: "Demo · Chapter 0 — Yomirra" });
    expect(result.twitter?.title).toBe(result.openGraph?.title);
  });
  it.each(["unknown", "suggestive", "pornographic", "erotica"] as const)("omits %s work data", contentRating => {
    expect(comicPreview("demo", item.id, { ...item, contentRating }, "private")).toEqual(socialPreview());
  });
  it.each(["", "http://img.example.org/1", "https://user:pass@example.org/c", "https://img.example.org/c?token=abc", "/api/image", "https://127.0.0.1/c"])("falls back for inaccessible or sensitive URL %s", coverUrl => {
    expect(socialPreview({ coverUrl })).toEqual(socialPreview());
  });
});
