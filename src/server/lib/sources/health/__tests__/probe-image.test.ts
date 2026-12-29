import { expect, it, vi } from "vitest";
import sharp from "sharp";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { decodeProbeImage } from "../probe-image";

vi.mock("@/server/lib/security/outbound-policy", () => ({ safeFetch: vi.fn() }));

it("decodes a synthetic raster and rejects invalid raster bytes through the bounded fetch seam", async () => {
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).png().toBuffer();
  const header = { "Content-Type": "image/png" };
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response(new Uint8Array(image), { headers: header }));
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: header }));
  const page = { index: 0, url: "https://image.example.test/chapter.png", referer: "https://reader.example.test/chapter" };
  await expect(decodeProbeImage(page, "fixture")).resolves.toBeUndefined();
  expect(safeFetch).toHaveBeenCalledWith(page.url, expect.objectContaining({
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      Referer: page.referer,
      Origin: "https://reader.example.test",
    },
    allowedOrigins: ["https://image.example.test"],
    maxSize: 15 * 1024 * 1024,
    maxRedirects: 2,
  }));
  await expect(decodeProbeImage(page, "fixture")).rejects.toMatchObject({ code: "PARSER_BROKEN", stage: "pages" });
});

it("keeps an upstream denial visible and never forwards credentials in a referer", async () => {
  const page = { index: 0, url: "https://image.example.test/page.jpg", referer: "https://user:pass@reader.example.test/" };
  vi.mocked(safeFetch).mockClear().mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(decodeProbeImage(page, "westmanga")).rejects.toMatchObject({ code: "UPSTREAM_BLOCKED", stage: "pages" });
  expect(safeFetch).toHaveBeenCalledExactlyOnceWith(page.url, expect.objectContaining({
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    relay: { enabled: true, sourceId: "westmanga" },
  }));

  vi.mocked(safeFetch).mockClear().mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(decodeProbeImage(page, "mangadex")).rejects.toMatchObject({ code: "UPSTREAM_BLOCKED", stage: "pages" });
  expect(safeFetch).toHaveBeenCalledExactlyOnceWith(page.url, expect.objectContaining({
    relay: undefined,
  }));
});
