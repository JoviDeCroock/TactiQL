/**
 * The app's own tests (`test/*.test.tsx`, `pnpm test`): run by Vitest with the tactiql plugin
 * (`vitest.config.ts`), as an app runs them, the guide's rules for connect(signal), one test each.
 */
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runOwnTests } from '../../../vitest.shared.ts';

it('passes, run by Vitest with the tactiql plugin', () => {
  const { status, output } = runOwnTests(join(import.meta.dirname, '..'));
  expect(output, output).toMatch(/Tests\s+7 passed \(7\)/);
  expect(status).toBe(0);
});
