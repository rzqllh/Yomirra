import { expect, test } from "./fixtures";

test("image AI stays disabled with the legacy public flag enabled", async ({ request, baseURL }) => {
  test.skip(!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
    process.env.YOMIRRA_E2E_MOCK_GEMINI !== "1" || process.env.YOMIRRA_PUBLIC_GEMINI_ALLOWED !== "yes",
    "Requires local mock gateway and public text route admission");
  for (const [route, data] of [
    ["ocr", { imageBase64: "aGVsbG8=" }],
    ["vision", { imageUrl: "https://example.test/image.jpg" }],
    ["translate", { pageUrl: "https://example.test/image.jpg" }],
  ] as const) {
    const response = await request.post("/api/ai/" + route, { data });
    expect(response.status()).toBe(403);
    expect(await response.json()).toMatchObject({ code: "BYOK_REQUIRED" });
  }
});
