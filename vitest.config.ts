import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from './vitest.shared.ts';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts'],
    // Half the cores and wide limits (see vitest.shared.ts): NOGQL_TEST_WORKERS=100% on a machine of one's own.
    ...sharedTestOptions,
  },
});
