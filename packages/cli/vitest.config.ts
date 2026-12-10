import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from '../../vitest.shared.ts';

// The CLI's tests run from this directory too (`npx vitest run test/cli.test.ts`), with the
// root config's workers and limits: without it a test gets vitest's 5 s.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    ...sharedTestOptions,
  },
});
