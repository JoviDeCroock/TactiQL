/**
 * The worker compiled the way a bundler plugin compiles it (`Compiler.transform`, no Vite)
 * and run under plain node, against the GraphQL server in the same process. The runtime is
 * `@tactiql/runtime`, without hooks; the development guard is on, so a field read that the
 * compiler did not select throws.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler, loadConfig } from '@tactiql/compiler';
import { afterAll, expect, it } from 'vitest';
import type { Summary } from '../src/report.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'node_modules', '.tactiql-run');

afterAll(() => rmSync(outDir, { recursive: true, force: true }));

it('pages, fetches, watches, mutates and subscribes outside any component', async () => {
  const compiler = await Compiler.create(await loadConfig(root));
  try {
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(join(outDir, 'src'), { recursive: true });
    copyFileSync(join(root, 'schema.graphql'), join(outDir, 'schema.graphql'));
    for (const name of readdirSync(join(root, 'src'))) {
      const file = join(root, 'src', name);
      const result = compiler.transform(file);
      expect(result?.diagnostics ?? []).toEqual([]);
      const code = result?.code ?? (await import('node:fs')).readFileSync(file, 'utf8');
      const js = stripTypeScriptTypes(code, { mode: 'strip' }).replace(/(from '\.\/[\w.]+)\.ts'/g, "$1.js'");
      writeFileSync(join(outDir, 'src', name.replace(/\.ts$/, '.js')), js);
    }
  } finally {
    compiler.close();
  }

  const output = execFileSync(process.execPath, [join(outDir, 'src', 'main.js')], {
    cwd: root,
    env: { ...process.env, NODE_ENV: 'development' },
    encoding: 'utf8',
  });
  const summary: Summary = JSON.parse(output);
  expect(summary).toEqual({
    viewer: 'Ada',
    total: 5,
    open: ['Write the compiler', 'Ship persisted operations', 'Take a nap'],
    byAuthor: { Ada: 3, Grace: 2 },
    added: 'Report for Ada (Ada)',
    openAfterAdding: 4,
  });
});
