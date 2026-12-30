/** `pnpm demo` (`scripts/change-a-read.ts`): what the root README shows of it is what it prints. */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const demo = (...args: string[]) =>
  spawnSync(process.execPath, [join(root, 'scripts', 'change-a-read.ts'), ...args], {
    encoding: 'utf8',
    // In color, as on a terminal.
    env: { ...process.env, NO_COLOR: undefined, FORCE_COLOR: '1' },
  });

it('prints the diff the README shows, then the read deleted again, and edits no file', () => {
  const readme = readFileSync(join(root, '..', '..', 'README.md'), 'utf8');
  const shown = /<!-- \$ pnpm demo -->\n```diff\n([\s\S]*?)```/.exec(readme)?.[1];
  const row = readFileSync(join(root, 'src', 'CountryRow.tsx'), 'utf8');
  const { stdout, stderr, status } = demo();
  expect(stderr).toBe('');
  expect(status).toBe(0);
  expect(stdout).toContain('\x1b[32m+  capital');
  const [added, removed] = stripVTControlCharacters(stdout).split('\n# Delete it again');
  expect(added).toBe(shown);
  expect(removed).toMatch(/^-  capital$/m);
  expect(readFileSync(join(root, 'src', 'CountryRow.tsx'), 'utf8')).toBe(row);
});

it('refuses a field the schema does not have, and names those it has', () => {
  const { stderr, status } = demo('capitol');
  expect(status).toBe(1);
  expect(stderr).toMatch(/no field "capitol".*\bcapital\b/);
});
