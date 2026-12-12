/**
 * The app's own tests (`test/*.test.tsx`, compiled by the tactiql Vite plugin as an app's
 * Vitest setup compiles them, `vitest.unit.config.ts`): server components and a server
 * action on connect(mockClient()), client components on <Provider value={mockClient()}>.
 * They are part of the TypeScript project, as an app's tests are.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

it('passes, run by Vitest with the tactiql plugin', () => {
  const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.unit.config.ts'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined },
  });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(output, output).toMatch(/Tests\s+20 passed \(20\)/);
  expect(result.status).toBe(0);
});
