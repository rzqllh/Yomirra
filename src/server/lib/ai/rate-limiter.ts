import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import type { AiTaskMode } from "@/server/lib/cache/ttl-policy";

export type AiRateLimitReason = "rate_limited" | "budget_exhausted";

export interface RateLimitDecision {
  allowed: boolean;
  reason?: AiRateLimitReason;
  retryAfterSeconds?: number;
}

export interface RateLimiterOptions {
  now?: () => number;
  interactivePerHour?: number;
  interactivePerMinute?: number;
  backgroundPerMinute?: number;
  dailyBudget?: number;
  interactiveShare?: number;
}

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function readDailyBudgetFromEnv(): number {
  const raw = Number(readRuntimeEnv("YOMIRRA_GEMINI_DAILY_BUDGET", process.env.YOMIRRA_GEMINI_DAILY_BUDGET));
  return Number.isSafeInteger(raw) && raw > 0 ? raw : 100;
}

interface DailyBudgetState {
  dayKey: string;
  interactive: number;
  background: number;
}

/**
 * Sliding-window per-client limiter plus a global daily budget split between
 * interactive (80%) and background (20%) Gemini traffic.
 */
export class RateLimiter {
  private readonly now: () => number;
  private readonly interactivePerHour: number;
  private readonly interactivePerMinute: number;
  private readonly backgroundPerMinute: number;
  private readonly dailyBudget: number;
  private readonly interactiveCap: number;
  private readonly backgroundCap: number;

  private readonly windows = new Map<string, number[]>();
  private daily: DailyBudgetState;

  constructor(options: RateLimiterOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.interactivePerHour = Math.max(1, options.interactivePerHour ?? 10);
    this.interactivePerMinute = Math.max(1, options.interactivePerMinute ?? 3);
    this.backgroundPerMinute = Math.max(1, options.backgroundPerMinute ?? 5);
    this.dailyBudget = Math.max(1, options.dailyBudget ?? readDailyBudgetFromEnv());
    const share = Math.min(1, Math.max(0, options.interactiveShare ?? 0.8));
    this.backgroundCap = Math.floor(this.dailyBudget * (1 - share) + 1e-9);
    this.interactiveCap = Math.max(1, this.dailyBudget - this.backgroundCap);
    this.daily = { dayKey: this.currentDayKey(), interactive: 0, background: 0 };
  }

  private currentDayKey(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private ensureDay(): void {
    const dayKey = this.currentDayKey();
    if (this.daily.dayKey !== dayKey) {
      this.daily = { dayKey, interactive: 0, background: 0 };
    }
  }

  private pruneWindow(key: string, windowMs: number, now: number): number[] {
    const entries = this.windows.get(key) ?? [];
    const fresh = entries.filter((timestamp) => now - timestamp < windowMs);
    if (fresh.length === 0) {
      this.windows.delete(key);
    } else {
      this.windows.set(key, fresh);
    }
    return fresh;
  }

  private windowDecision(
    key: string,
    limit: number,
    windowMs: number,
    now: number,
  ): RateLimitDecision | null {
    const entries = this.pruneWindow(key, windowMs, now);
    if (entries.length < limit) return null;
    const oldest = entries[0] ?? now;
    const retryAfterMs = Math.max(1, oldest + windowMs - now);
    return {
      allowed: false,
      reason: "rate_limited",
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  consume(identity: string, mode: AiTaskMode = "interactive"): RateLimitDecision {
    const now = this.now();
    const clientKey = identity.slice(0, 128) || "anonymous";
    this.ensureDay();

    if (mode === "background") {
      const perMinute = this.windowDecision(
        `bg:min:${clientKey}`,
        this.backgroundPerMinute,
        MINUTE_MS,
        now,
      );
      if (perMinute) return perMinute;
      if (this.daily.background >= this.backgroundCap) {
        return {
          allowed: false,
          reason: "budget_exhausted",
          retryAfterSeconds: this.secondsUntilNextDay(now),
        };
      }
      this.record(`bg:min:${clientKey}`, now);
      this.daily.background += 1;
      return { allowed: true };
    }

    const perMinute = this.windowDecision(
      `int:min:${clientKey}`,
      this.interactivePerMinute,
      MINUTE_MS,
      now,
    );
    if (perMinute) return perMinute;

    const perHour = this.windowDecision(
      `int:hr:${clientKey}`,
      this.interactivePerHour,
      HOUR_MS,
      now,
    );
    if (perHour) return perHour;

    if (this.daily.interactive >= this.interactiveCap) {
      return {
        allowed: false,
        reason: "budget_exhausted",
        retryAfterSeconds: this.secondsUntilNextDay(now),
      };
    }

    this.record(`int:min:${clientKey}`, now);
    this.record(`int:hr:${clientKey}`, now);
    this.daily.interactive += 1;
    return { allowed: true };
  }

  private record(key: string, now: number): void {
    const entries = this.pruneWindow(key, key.startsWith("int:hr") ? HOUR_MS : MINUTE_MS, now);
    entries.push(now);
    this.windows.set(key, entries);
  }

  private secondsUntilNextDay(now: number): number {
    const nextDay = new Date(now);
    nextDay.setUTCHours(24, 0, 0, 0);
    return Math.max(1, Math.ceil((nextDay.getTime() - now) / 1000));
  }

  reset(): void {
    this.windows.clear();
    this.daily = { dayKey: this.currentDayKey(), interactive: 0, background: 0 };
  }

  getDailyUsage(): { interactive: number; background: number; interactiveCap: number; backgroundCap: number } {
    this.ensureDay();
    return {
      interactive: this.daily.interactive,
      background: this.daily.background,
      interactiveCap: this.interactiveCap,
      backgroundCap: this.backgroundCap,
    };
  }
}
