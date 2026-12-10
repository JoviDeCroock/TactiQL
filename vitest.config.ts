import { configDefaults, defineConfig } from 'vitest/config';
import { sharedTestOptions } from './vitest.shared.ts';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts'],
    // Projects the tests make under a test directory (`.scratch/`) may hold test files of their own.
    exclude: [...configDefaults.exclude, '**/.scratch/**'],
    // Preact's frames end with the test that asked for them (see the file).
    setupFiles: ['packages/runtime/test/preact-frames.ts'],
    // Half the cores and wide limits (see vitest.shared.ts): NOGQL_TEST_WORKERS=100% on a machine of one's own.
    ...sharedTestOptions,
  },
});
