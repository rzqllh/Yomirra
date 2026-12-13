import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  rateLimitResult: {
    success: true,
    headers: {
      "X-RateLimit-Limit": "10",
      "X-RateLimit-Remaining": "9",
      "X-RateLimit-Reset": "60",
    },
  } as { success: boolean; unavailable?: boolean; headers: Record<string, string> },
  createVerifiedAdultSession: vi.fn(),
}));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: vi.fn(async () => state.rateLimitResult),
  applyRateLimitHeaders: <T extends Response>(response: T, rateLimit: { headers: Record<string, string> }) => {
    for (const [k, v] of Object.entries(rateLimit.headers)) response.headers.set(k, v);
    return response;
  },
  createRateLimitRejection: vi.fn((rateLimit: { unavailable?: boolean; headers: Record<string, string> }) =>
    new Response(
      JSON.stringify({ error: { message: rateLimit.unavailable ? "Service temporarily unavailable" : "Too Many Requests" } }),
      {
        status: rateLimit.unavailable ? 503 : 429,
        headers: {
          "content-type": "application/json",
          "Cache-Control": "private, no-store",
          ...rateLimit.headers,
        },
      }
    )
  ),
}));

vi.mock("@/server/lib/auth/admin-auth", () => ({
  ADULT_SESSION_COOKIE: "yomirra_adult_session",
  createVerifiedAdultSession: state.createVerifiedAdultSession,
}));

import { DELETE, POST } from "../route";
import { checkRateLimitPolicy } from "@/server/lib/security/rate-limit";

describe("Adult session route (/api/auth/adult-session)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.rateLimitResult = {
      success: true,
      headers: {
        "X-RateLimit-Limit": "10",
        "X-RateLimit-Remaining": "9",
        "X-RateLimit-Reset": "60",
      },
    };
  });

  it("enforces adultSession rate limiting on POST and rejects before verifying token", async () => {
    state.rateLimitResult = {
      success: false,
      headers: {
        "X-RateLimit-Limit": "10",
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": "45",
      },
    };

    const req = new NextRequest("https://yomirra.example/api/auth/adult-session", {
      method: "POST",
      headers: {
        origin: "https://yomirra.example",
        authorization: "Bearer token",
      },
    });
    const res = await POST(req);

    expect(checkRateLimitPolicy).toHaveBeenCalledWith(req, "adultSession");
    expect(res.status).toBe(429);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(state.createVerifiedAdultSession).not.toHaveBeenCalled();
  });

  it("enforces adultSession rate limiting on DELETE", async () => {
    state.rateLimitResult = {
      success: false,
      unavailable: true,
      headers: {
        "X-RateLimit-Limit": "10",
        "X-RateLimit-Remaining": "10",
        "X-RateLimit-Reset": "60",
      },
    };

    const req = new NextRequest("https://yomirra.example/api/auth/adult-session", {
      method: "DELETE",
      headers: { origin: "https://yomirra.example" },
    });
    const res = await DELETE(req);

    expect(checkRateLimitPolicy).toHaveBeenCalledWith(req, "adultSession");
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("applies rate-limit and no-store headers on POST and DELETE responses", async () => {
    state.createVerifiedAdultSession.mockResolvedValueOnce("signed-adult-cookie");

    const postReq = new NextRequest("https://yomirra.example/api/auth/adult-session", {
      method: "POST",
      headers: {
        origin: "https://yomirra.example",
        authorization: "Bearer verified-id-token",
      },
    });
    const postRes = await POST(postReq);
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(postRes.headers.get("X-RateLimit-Remaining")).toBe("9");
    expect(postRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(postRes.headers.get("set-cookie")).toContain("yomirra_adult_session=signed-adult-cookie");

    const crossOriginDelete = await DELETE(
      new NextRequest("https://yomirra.example/api/auth/adult-session", {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      })
    );
    expect(crossOriginDelete.status).toBe(403);
    expect(crossOriginDelete.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(crossOriginDelete.headers.get("Cache-Control")).toBe("private, no-store");

    const deleteRes = await DELETE(
      new NextRequest("https://yomirra.example/api/auth/adult-session", {
        method: "DELETE",
        headers: { origin: "https://yomirra.example" },
      })
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(deleteRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(deleteRes.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });

  it("denies unauthorized/guest POST and apex-vs-www origin mismatch with 403 without setting cookie", async () => {
    state.createVerifiedAdultSession.mockResolvedValue(null);

    const guestReq = new NextRequest("https://yomirra.web.id/api/auth/adult-session", {
      method: "POST",
      headers: { origin: "https://yomirra.web.id" },
    });
    const guestRes = await POST(guestReq);
    expect(guestRes.status).toBe(403);
    expect(await guestRes.json()).toMatchObject({ error: { code: "CONTENT_RESTRICTED" } });
    expect(guestRes.headers.get("set-cookie")).toBeNull();

    const mismatchReq = new NextRequest("https://yomirra.web.id/api/auth/adult-session", {
      method: "POST",
      headers: {
        origin: "https://www.yomirra.web.id",
        authorization: "Bearer verified-id-token",
      },
    });
    const mismatchRes = await POST(mismatchReq);
    expect(mismatchRes.status).toBe(403);
    expect(mismatchRes.headers.get("set-cookie")).toBeNull();
  });
});
