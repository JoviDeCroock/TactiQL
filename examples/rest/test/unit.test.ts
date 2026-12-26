/**
 * The app's own tests (`test/*.test.tsx`, `pnpm test`): run by Vitest with the tactiql plugin
 * (`vitest.config.ts`), as an app runs them, against the REST handler of `server/rest.ts`.
 */
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runOwnTests } from '../../../vitest.shared.ts';

it('passes, run by Vitest with the tactiql plugin', () => {
  const { status, output } = runOwnTests(join(import.meta.dirname, '..'));
  expect(output, output).toMatch(/Tests\s+3 passed \(3\)/);
  expect(status).toBe(0);
});
