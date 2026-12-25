import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { env } from "@/server/config/env";
import { runMicroShelvesCron } from "@/server/lib/workers/micro-shelves-cron";
import { POST } from "./route";

vi.mock("@/server/config/env", () => ({ env: {} }));
vi.mock("@/server/lib/workers/micro-shelves-cron", () => ({ runMicroShelvesCron: vi.fn() }));
const run = vi.mocked(runMicroShelvesCron);
const post = (authorization?: string) => POST(new Request("http://localhost/api/cron/micro-shelves", {
  method: "POST", headers: authorization ? { authorization } : {},
}));
beforeEach(() => {
  env.CRON_SECRET = randomUUID();
  run.mockReset().mockResolvedValue({ published: 4, attempts: 3, cached: 0, reason: null });
});

it("requires an exact configured bearer", async () => {
  for (const auth of [undefined, env.CRON_SECRET, "Bearer " + randomUUID()]) expect((await post(auth)).status).toBe(401);
  env.CRON_SECRET = undefined;
  expect((await post("Bearer undefined")).status).toBe(401);
  expect(run).not.toHaveBeenCalled();
});

it("rejects concurrent runs and releases the lock even after storage failure", async () => {
  const auth = "Bearer " + env.CRON_SECRET;
  run.mockRejectedValueOnce(new Error("sensitive"));
  const first = post(auth);
  expect((await post(auth)).status).toBe(409);
  const failure = await first;
  expect(failure.status).toBe(503);
  expect(await failure.text()).not.toContain("sensitive");
  const ok = await post(auth);
  expect(ok.headers.get("cache-control")).toContain("no-store");
  expect(await ok.json()).toMatchObject({ published: 4 });
});
