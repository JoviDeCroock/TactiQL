import { configDefaults, defineConfig } from 'vitest/config';
import { sharedTestOptions } from './vitest.shared.ts';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'examples/*/test/**/*.test.ts'],
    // Projects the tests make under a test directory (`.scratch/`) may hold test files of their own.
    exclude: [...configDefaults.exclude, '**/.scratch/**'],
    // Preact's frames end with the test that asked for them, and React's Suspense throttle is not waited for (see the files).
    setupFiles: ['packages/runtime/test/preact-frames.ts', 'packages/runtime/test/react-throttle.ts'],
    ...sharedTestOptions,
  },
});
