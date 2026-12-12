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
  expect(safeFetch).toHaveBeenCalledWith(page.url, expect.objectContaining({ maxSize: 15 * 1024 * 1024, maxRedirects: 2 }));
  await expect(decodeProbeImage(page, "fixture")).rejects.toMatchObject({ code: "PARSER_BROKEN", stage: "pages" });
});
