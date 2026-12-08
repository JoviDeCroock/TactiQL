/**
 * The manifest a Vite build writes is the one `nogql persist` writes, byte for byte.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import nogql from '../src/index.ts';
import { makeProject, scratch } from './served.ts';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', '..', 'cli', 'bin', 'nogql.js');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the persisted manifest of a Vite build', () => {
  it('is what nogql persist writes', { timeout: 240_000 }, async () => {
    const root = makeProject('vite-manifest', 'typescript');
    const out = join(root, 'persist', 'operations.json');
    const persist = spawnSync(process.execPath, [cli, 'persist', out], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(persist.status, persist.stderr).toBe(0);

    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [nogql()],
      build: { outDir: join(root, 'dist'), write: true, rollupOptions: { input: join(root, 'src', 'main.tsx'), external: [/^react/, /^@nogql\/runtime/, /^@urql/, /^graphql/] } },
    });
    const manifest = join(root, 'persisted-operations.json');
    const built = readFileSync(manifest, 'utf8');
    expect(built).toBe(readFileSync(out, 'utf8'));
  });
});
