import { describe, expect, it, vi } from "vitest";
import { notifyDeployment } from "./deploy-notify.service";
import { readDeployRedisState, sendDeployNotification } from "./deploy-notify.repository";

vi.mock("./deploy-notify.repository", () => ({
  readDeployRedisState: vi.fn(),
  sendDeployNotification: vi.fn(),
}));

describe("deployment notification", () => {
  it("formats the existing receipt with a bounded commit and degraded Redis status", async () => {
    vi.mocked(readDeployRedisState).mockResolvedValueOnce("❌ DOWN");
    await notifyDeployment("1234567890", "production", "https://example.test");
    expect(sendDeployNotification).toHaveBeenCalledOnce();
    expect(sendDeployNotification).toHaveBeenCalledWith(expect.stringContaining("Commit: `1234567`"));
    expect(sendDeployNotification).toHaveBeenCalledWith(expect.stringContaining("Redis: ❌ DOWN"));
  });
});
