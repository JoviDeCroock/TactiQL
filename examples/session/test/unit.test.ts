/**
 * The app's own tests (`test/*.test.tsx`, `pnpm test`): run by Vitest with the tactiql plugin
 * (`vitest.config.ts`), as an app runs them, the guide's rules for connect(signal), one test each.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

it('passes, run by Vitest with the tactiql plugin', () => {
  const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitest, 'run'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined },
  });
  const output = stripVTControlCharacters(`${result.stdout}\n${result.stderr}`);
  expect(output, output).toMatch(/Tests\s+7 passed \(7\)/);
  expect(result.status).toBe(0);
});
