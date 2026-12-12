/**
 * The command the CLI prints to run the project's own tactiql is one that never downloads a package: the
 * unscoped npm name `tactiql` belongs to an unrelated package, which plain `npx tactiql` fetches and runs
 * where @tactiql/cli is not installed. Each package manager's refusing form, from its lockfile or the
 * `packageManager` field, in the directory or one above it.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runner } from '../src/runner.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-runner-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string, files: Record<string, string>): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'apps', 'web'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, file), text);
  return join(root, 'apps', 'web');
}

describe('runner', () => {
  it.each([
    ['npm', { 'package-lock.json': '{}' }, 'npx --no -- tactiql'],
    ['none', {}, 'npx --no -- tactiql'],
    ['pnpm', { 'pnpm-lock.yaml': '' }, 'pnpm exec tactiql'],
    ['pnpm-workspace', { 'pnpm-workspace.yaml': '' }, 'pnpm exec tactiql'],
    ['yarn', { 'yarn.lock': '' }, 'yarn tactiql'],
    ['bun', { 'bun.lock': '' }, 'bunx --no-install tactiql'],
    ['field', { 'package.json': '{ "packageManager": "yarn@4.6.0" }', 'package-lock.json': '{}' }, 'yarn tactiql'],
  ] as const)('%s', (name, files, form) => {
    expect(runner(project(name, files))).toBe(form);
  });
});
