/**
 * The app's own checks, as its CI runs them: its tests (Vitest with the tactiql plugin), its
 * `tsc` on TypeScript 5.9 with skipLibCheck off (the generated modules and @tactiql/runtime's
 * types included), and `tactiql check`, whose compiler runs on tsrs: the app keeps its TypeScript.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const env = { ...process.env, NODE_ENV: 'test', VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined };

it('passes, run by Vitest with the tactiql plugin', () => {
  const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitest, 'run'], { cwd: root, encoding: 'utf8', env });
  const output = stripVTControlCharacters(`${result.stdout}\n${result.stderr}`);
  expect(output, output).toMatch(/Tests\s+9 passed \(9\)/);
  expect(result.status).toBe(0);
});

it("type-checks with the app's TypeScript 5.9, skipLibCheck off", () => {
  const typescript = dirname(require.resolve('typescript/package.json'));
  expect(require('typescript/package.json').version).toMatch(/^5\.9\./);
  const result = spawnSync(process.execPath, [join(typescript, 'bin', 'tsc'), '--noEmit', '-p', root], { cwd: root, encoding: 'utf8' });
  expect(`${result.stdout}${result.stderr}`).toBe('');
  expect(result.status).toBe(0);
});

it('passes tactiql check, on tsrs (the app has TypeScript 5.9)', async () => {
  const cli = join(root, 'node_modules', '@tactiql', 'cli', 'bin', 'tactiql.js');
  const result = spawnSync(process.execPath, [cli, 'check'], { cwd: root, encoding: 'utf8' });
  expect(result.stdout).toContain('2 operation(s) OK');
  expect(result.status).toBe(0);
  const { loadBackend } = await import('../../../packages/compiler/src/checker/backend.ts');
  expect((await loadBackend(undefined, root)).name).toBe('tsrs');
});
