import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '../../vitest.shared.ts';

// The compiler's tests run from this directory too (`npx vitest run test/diagnostics.test.ts`),
// with the root config's workers and limits.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    ...sharedTestOptions,
  },
});
