import { defineConfig } from 'vitest/config';
import { sharedTestOptions } from './vitest.shared.ts';

// The whole edit matrix (`pnpm test:matrix`): every edit of every module of the soundness
// fixture and the shared app, on both backends, against a cold build. Not in `pnpm test`,
// which runs its fixed cut (packages/compiler/test/editMatrixCut.test.ts). The files run one at a
// time: each is an hour or more of compiling, and side by side they load the machine past what
// their limits were measured at.
export default defineConfig({
  test: {
    include: ['packages/compiler/test/*.matrix.ts'],
    ...sharedTestOptions,
    fileParallelism: false,
  },
});
