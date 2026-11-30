import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './vitest.setup.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx,js,jsx}'],
    // Keep jsdom forks below the machine's logical-core count to avoid import-time contention.
    maxWorkers: 8,
    // Windows workers can finish assertions but stall on teardown when a handle
    // (fetch keep-alive, IndexedDB, timer) outlives the suite. Report it without
    // turning an otherwise green run into a failure.
    teardownTimeout: 5_000,
    // 10s hook/test budget is too tight for Redis-driven suites on loaded Windows
    // runners; keep tests honest while removing load-dependent flakes.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
