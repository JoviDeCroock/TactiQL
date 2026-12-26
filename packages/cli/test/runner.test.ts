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
import { runnable, runner } from '../src/runner.ts';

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

describe('runnable', () => {
  it.each([
    ['run `tactiql print X`', 'run `yarn tactiql print X`'],
    ['npx tactiql init', 'yarn tactiql init'],
    ['Run "tactiql <command> --help"', 'Run "yarn tactiql <command> --help"'],
    ['(tactiql codegen).', '(yarn tactiql codegen).'],
    ['A line of it: tactiql at src/a.ts:4', 'A line of it: yarn tactiql at src/a.ts:4'],
    ['tactiql impact next.graphql', 'yarn tactiql impact next.graphql'],
    ['tactiql usage --unused, tactiql lsp --stdio', 'yarn tactiql usage --unused, yarn tactiql lsp --stdio'],
    // Already a form that never downloads, a name, the config file, a message's prefix, a word, the warning.
    ['npx --no -- tactiql check', 'npx --no -- tactiql check'],
    ['pnpm exec tactiql why a', 'pnpm exec tactiql why a'],
    ['bunx --no-install tactiql agents', 'bunx --no-install tactiql agents'],
    ['@tactiql/cli and tactiql.config.ts', '@tactiql/cli and tactiql.config.ts'],
    ['tactiql: the tactiql config', 'tactiql: the tactiql config'],
    ['tactiql printer, tactiql check-in', 'tactiql printer, tactiql check-in'],
    ['Never plain npx tactiql: it downloads', 'Never plain npx tactiql: it downloads'],
    // A sentence whose subject is the tool: the diff's title, a throw in tactiql itself.
    [
      'tactiql diff against main (merge base 1a2b3c4d5): no operation changes.',
      'tactiql diff against main (merge base 1a2b3c4d5): no operation changes.',
    ],
    ['tactiql check stopped on an error in tactiql itself', 'tactiql check stopped on an error in tactiql itself'],
    ['Run "tactiql diff" against the base', 'Run "yarn tactiql diff" against the base'],
  ])('%s', (text, written) => {
    expect(runnable(text, 'yarn tactiql')).toBe(written);
  });
});
