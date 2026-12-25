import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './vitest.setup.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx,js,jsx}', 'tests/integration/**/*.{test,spec}.{ts,tsx,js,jsx}'],
    // Keep jsdom forks below the machine's logical-core count to avoid import-time contention.
    maxWorkers: 8,
    // Node 25+ ships a global localStorage that shadows jsdom's; CI runs Node 22 where this flag is a no-op.
    execArgv: ['--no-experimental-webstorage'],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
