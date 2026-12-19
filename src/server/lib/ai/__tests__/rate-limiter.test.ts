import { describe, expect, it } from "vitest";
import { RateLimiter } from "../rate-limiter";

function clock(start = 1_800_000_000_000) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

describe("RateLimiter", () => {
  it("enforces the interactive burst window and recovers after a minute", () => {
    const time = clock();
    const limiter = new RateLimiter({
      now: time.now,
      interactivePerMinute: 3,
      interactivePerHour: 10,
    });

    expect(limiter.consume("ip-1").allowed).toBe(true);
    expect(limiter.consume("ip-1").allowed).toBe(true);
    expect(limiter.consume("ip-1").allowed).toBe(true);

    const blocked = limiter.consume("ip-1");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("rate_limited");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    expect(limiter.consume("ip-2").allowed).toBe(true);
    time.advance(60_001);
    expect(limiter.consume("ip-1").allowed).toBe(true);
  });

  it("enforces the hourly interactive ceiling", () => {
    const time = clock();
    const limiter = new RateLimiter({
      now: time.now,
      interactivePerMinute: 3,
      interactivePerHour: 4,
    });

    expect(limiter.consume("ip-1").allowed).toBe(true);
    expect(limiter.consume("ip-1").allowed).toBe(true);
    expect(limiter.consume("ip-1").allowed).toBe(true);
    time.advance(60_001);
    expect(limiter.consume("ip-1").allowed).toBe(true);

    time.advance(60_001);
    const blocked = limiter.consume("ip-1");
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("rate_limited");
  });

  it("splits the global daily budget 80/20 with background capped at 20%", () => {
    const time = clock();
    const limiter = new RateLimiter({ now: time.now, dailyBudget: 5 });

    const usage = limiter.getDailyUsage();
    expect(usage.interactiveCap).toBe(4);
    expect(usage.backgroundCap).toBe(1);

    expect(limiter.consume("cron", "background").allowed).toBe(true);
    const backgroundBlocked = limiter.consume("cron", "background");
    expect(backgroundBlocked.allowed).toBe(false);
    expect(backgroundBlocked.reason).toBe("budget_exhausted");

    for (let i = 0; i < 4; i += 1) {
      expect(limiter.consume(`user-${i}`).allowed).toBe(true);
    }
    const interactiveBlocked = limiter.consume("user-4");
    expect(interactiveBlocked.allowed).toBe(false);
    expect(interactiveBlocked.reason).toBe("budget_exhausted");

    time.advance(24 * 60 * 60 * 1000);
    expect(limiter.consume("user-5").allowed).toBe(true);
  });
});
