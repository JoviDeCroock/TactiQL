import { defineConfig } from 'vitest/config';

// The compiler's tests run from this directory too (`npx vitest run test/diagnostics.test.ts`):
// the first compile of a run builds a TypeScript program, which takes longer than vitest's 5 s
// default on a loaded machine. As the root config: hang detectors, not speed checks.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 240_000,
    hookTimeout: 240_000,
  },
});
