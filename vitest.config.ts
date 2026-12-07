import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts'],
    // Hang detectors, not speed checks: process-spawning tests take minutes when the machine is busy.
    testTimeout: 240_000,
    hookTimeout: 240_000,
  },
});
