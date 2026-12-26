/**
 * `tactiql check --watch` without `--poll`, as an app runs it: recursive `fs.watch`, the
 * operating system's file events. One edit, and a check of it follows. The other watch tests
 * of the repository poll (see the Vite plugin's `watching.ts`, and `--poll` in
 * `watch.test.ts`). This one depends on fseventsd, which other processes on the machine can
 * keep busy for seconds, so the edit is saved again each second until a line reports it, and
 * the limit is long. The watch also looks at every module's time once a second, so this shows
 * that an edit is reported without `--poll`; it does not show which of the two found it.
 */
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const fixture = join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-os-events-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('tactiql check --watch with the OS file events checks an edit', { timeout: compileLimit(30) }, async () => {
  const root = join(scratch, 'edit');
  cpSync(fixture, root, { recursive: true });
  linkRuntime(root);
  writeFileSync(
    join(root, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', runtime: '@tactiql/runtime', backend: 'typescript' }),
  );
  rmSync(join(root, 'tactiql.config.ts'));
  const child = spawn(process.execPath, [bin, 'check', '--watch', '--json'], {
    cwd: root,
    env: { ...process.env, NO_COLOR: '1' },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const lines = () =>
    stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { ok: boolean; changed: string[] });
  try {
    while (!lines().length) {
      expect(child.exitCode, stderr).toBeNull();
      await sleep(100);
    }
    const file = join(root, 'src', 'edited.ts');
    for (let save = 0; lines().length < 2; save++) {
      if (save % 10 === 0) writeFileSync(file, `export const edited = ${save};\n`);
      await sleep(100);
    }
    expect(lines()[1]!.changed).toContain('src/edited.ts');
  } finally {
    child.kill('SIGKILL');
  }
});
