/**
 * Which type checker the compiler runs on: an app on TypeScript 5 keeps its TypeScript and
 * its `tsc`, and the compiler runs on the tsrs it depends on.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hasCheckerApi, loadBackend } from '../src/checker/backend.ts';

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A project whose node_modules has `typescript` at `version`, without the TypeScript 7 API (5.x has no `sync` entry). */
function projectOn(version: string): string {
  const root = mkdtempSync(join(tmpdir(), 'tactiql-backend-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', devDependencies: { typescript: version } }));
  mkdirSync(join(root, 'node_modules/typescript/lib'), { recursive: true });
  writeFileSync(
    join(root, 'node_modules/typescript/package.json'),
    JSON.stringify({ name: 'typescript', version, main: 'lib/typescript.js' }),
  );
  writeFileSync(join(root, 'node_modules/typescript/lib/typescript.js'), 'module.exports = {};');
  return root;
}

describe('the type checker', () => {
  it('is tsrs, which @tactiql/compiler depends on, in a project on TypeScript 5', async () => {
    const backend = await loadBackend(undefined, projectOn('5.9.3'));
    expect(backend.name).toBe('tsrs');
    expect(typeof backend.sync.API).toBe('function');
  });

  it("is the project's typescript when it is 7.1 or newer", async () => {
    // The repository's examples have typescript 7.1.1-rc.
    const backend = await loadBackend(undefined, join(import.meta.dirname, '../../../examples/todos'));
    expect(backend.name).toBe('typescript');
  });

  it("backend: 'typescript' in a project on TypeScript 5 says in one line what to do", async () => {
    // `self` in the project too: no TypeScript 7 this package could resolve instead (in the
    // repository it resolves the workspace's).
    const root = projectOn('5.9.3');
    await expect(loadBackend('typescript', root, join(root, 'package.json'))).rejects.toThrow(
      `tactiql: backend 'typescript' needs typescript 7.1 or newer, and this project has typescript 5.9.3. ` +
        'Remove "backend" from the config: the compiler then runs on tsrs, which @tactiql/compiler brings, and the project keeps its TypeScript.',
    );
  });

  it("backend: 'typescript' runs on a TypeScript 7 this package resolves, though the project has 5.x", async () => {
    expect((await loadBackend('typescript', projectOn('5.9.3'))).name).toBe('typescript');
  });

  it("backend: 'tsrs' is tsrs", async () => {
    expect((await loadBackend('tsrs', projectOn('5.9.3'))).name).toBe('tsrs');
  });

  it('has the TypeScript 7 API from 7.1 on', () => {
    expect(
      ['5.9.3', '6.0.2', '7.0.2', '7.1.0-beta', '7.1.1-rc', '7.2.0-dev.20261209.1', '8.0.0', undefined].map(
        hasCheckerApi,
      ),
    ).toEqual([false, false, false, true, true, true, true, false]);
  });
});
