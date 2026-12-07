import { defineConfig } from 'vitest/config';

// The end-to-end test: next build, next start and next dev, with Turbopack and with webpack.
export default defineConfig({
  test: { include: ['e2e/**/*.test.ts'], testTimeout: 240_000, hookTimeout: 60_000 },
});
