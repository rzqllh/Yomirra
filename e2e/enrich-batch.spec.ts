import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("enrichment accepts POST only and rejects absent or incorrect cron credentials", async ({ request }) => {
  const path = "/api/cron/enrich-batch";
  expect((await request.get(path)).status()).toBe(405);
  for (const headers of [undefined, { Authorization: `Bearer ${randomUUID()}` }]) {
    const response = await request.post(path, { headers });
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  }
});
