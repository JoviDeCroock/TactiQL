import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts'],
    // Projects the tests make under a test directory (`.scratch/`) may hold test files of their own.
    exclude: [...configDefaults.exclude, '**/.scratch/**'],
    // Hang detectors, not speed checks: process-spawning tests take minutes when the machine is busy.
    testTimeout: 240_000,
    hookTimeout: 240_000,
  },
});
