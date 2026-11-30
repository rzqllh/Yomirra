import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  authorized: true,
  rateLimited: false,
  testCustomSourceParser: vi.fn(),
}));

vi.mock("@/server/lib/auth/admin-auth", () => ({
  requireAdminAuth: async () =>
    state.authorized
      ? { authorized: true, admin: { uid: "admin-1", email: "owner@yomirra.test" } }
      : { authorized: false, response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) },
}));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: async () =>
    state.rateLimited
      ? { success: false, unavailable: false, headers: { "X-RateLimit-Reset": "30" } }
      : { success: true, headers: {} },
  createRateLimitRejection: () =>
    new Response(JSON.stringify({ error: { message: "Too Many Requests" } }), {
      status: state.rateLimited ? 429 : 503,
      headers: { "content-type": "application/json" },
    }),
}));

vi.mock("@/server/lib/sources/custom-source-service", () => ({
  testCustomSourceParser: state.testCustomSourceParser,
}));

import { POST } from "../route";

const validSource = {
  id: "sample",
  name: "Sample",
  baseUrl: "https://sample.example",
  type: "html",
  selectors: {
    popularPath: "/",
    popularListSelector: ".item",
    titleSelector: ".title",
    coverSelector: "img",
    linkSelector: "a",
  },
};

function request(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new NextRequest("https://yomirra.example/api/admin/sources/custom/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("POST /api/admin/sources/custom/test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.authorized = true;
    state.rateLimited = false;
  });

  it("rejects malformed JSON with 400 before contacting the parser", async () => {
    const response = await POST(request("{not-json"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Body permintaan tidak valid" });
    expect(state.testCustomSourceParser).not.toHaveBeenCalled();
  });

  it("rejects an empty body with 400", async () => {
    const response = await POST(request(null));

    expect(response.status).toBe(400);
    expect(state.testCustomSourceParser).not.toHaveBeenCalled();
  });

  it("rejects an oversized body without trusting Content-Length", async () => {
    const response = await POST(request(JSON.stringify({ id: "x".repeat(17 * 1024) })));

    expect(response.status).toBe(400);
    expect(state.testCustomSourceParser).not.toHaveBeenCalled();
  });

  it("keeps the schema error shape for invalid configurations", async () => {
    const response = await POST(request(JSON.stringify({ id: "A", name: "x" })));

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("Konfigurasi sumber tidak valid untuk diuji");
    expect(body.details).toBeTruthy();
    expect(state.testCustomSourceParser).not.toHaveBeenCalled();
  });

  it("runs the parser for a valid bounded payload", async () => {
    state.testCustomSourceParser.mockResolvedValueOnce({
      success: true,
      latencyMs: 12,
      extractedCount: 1,
      items: [{ title: "Sample" }],
    });

    const response = await POST(request(JSON.stringify(validSource)));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true });
    expect(state.testCustomSourceParser).toHaveBeenCalledWith(expect.objectContaining({ id: "sample" }));
  });

  it("preserves auth and rate-limit contracts", async () => {
    state.authorized = false;
    const unauthorized = await POST(request(JSON.stringify(validSource)));
    expect(unauthorized.status).toBe(401);

    state.authorized = true;
    state.rateLimited = true;
    const limited = await POST(request(JSON.stringify(validSource)));
    expect(limited.status).toBe(429);
    expect(state.testCustomSourceParser).not.toHaveBeenCalled();
  });
});
