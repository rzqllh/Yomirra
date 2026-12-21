// Background scans share a smaller budget than interactive source reads. Keep
// the client ceiling at or below every built-in manifest without bundling them.
export const UPDATE_RPM = 20;
export const UPDATE_SOURCE_LIMIT = 2;
export const CONCURRENCY_LIMIT = 3;

type Job = {
  source: string;
  start: () => void;
  signal?: AbortSignal;
  cancel: () => void;
};

export class UpdateQueue {
  private pending: Job[] = [];
  private active = new Map<string, number>();
  private starts = new Map<string, number[]>();
  private timer?: ReturnType<typeof setTimeout>;

  run<T>(source: string, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const job: Job = {
        source, signal,
        cancel: () => {
          this.pending = this.pending.filter(entry => entry !== job);
          reject(signal?.reason);
          this.drain();
        },
        start: async () => {
          try { resolve(await load()); }
          catch (error) { reject(error); }
          finally {
            const remaining = (this.active.get(source) ?? 1) - 1;
            if (remaining) this.active.set(source, remaining);
            else this.active.delete(source);
            // Let the caller apply Retry-After before the next queued poll.
            queueMicrotask(() => this.drain());
          }
        },
      };
      signal?.throwIfAborted();
      signal?.addEventListener("abort", job.cancel, { once: true });
      this.pending.push(job);
      this.drain();
    });
  }

  private drain() {
    clearTimeout(this.timer);
    const now = Date.now();
    for (const [id, times] of this.starts) {
      while (times.length && times[0] <= now - 60_000) times.shift();
      if (!times.length) this.starts.delete(id);
    }
    let active = Array.from(this.active.values()).reduce((sum, n) => sum + n, 0);
    let wakeAt = Infinity;
    for (const job of [...this.pending]) {
      if (active >= CONCURRENCY_LIMIT) break;
      const count = this.active.get(job.source) ?? 0;
      if (count >= UPDATE_SOURCE_LIMIT) continue;
      const times = this.starts.get(job.source) ?? [];
      if (times.length >= UPDATE_RPM) {
        wakeAt = Math.min(wakeAt, times[0] + 60_000);
        continue;
      }
      this.pending.splice(this.pending.indexOf(job), 1);
      job.signal?.removeEventListener("abort", job.cancel);
      times.push(now);
      this.starts.set(job.source, times);
      this.active.set(job.source, count + 1);
      active++;
      job.start();
    }
    if (Number.isFinite(wakeAt)) this.timer = setTimeout(() => this.drain(), Math.max(0, wakeAt - now));
  }
}

export const updateQueue = new UpdateQueue();
