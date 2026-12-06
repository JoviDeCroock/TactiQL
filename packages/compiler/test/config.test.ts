import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, RUNTIME_ENTRIES } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'nogql-config-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A project of its own: the generated module is written into it. */
function project(name: string, runtime: string): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }\n');
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', noEmit: true },
    include: ['src'],
  }));
  writeFileSync(join(root, 'src', 'runtime.ts'), runtime);
  return root;
}

describe('runtime setting', () => {
  it('lists the entries of @nogql/runtime when it names one without startQuery()', () => {
    for (const runtime of ['@nogql/runtime', '@nogql/runtime/standalon']) {
      expect(() => resolveConfig({ schema: 'schema.graphql', runtime }, scratch)).toThrow(
        `nogql: "runtime" is "${runtime}", which does not export startQuery() and the other functions the generated module imports. ` +
          'Set "runtime" to "@nogql/runtime/react" (React; the default), "@nogql/runtime/preact" (Preact), or to a module of your own ' +
          'that exports the same functions and types.',
      );
    }
  });

  it('knows every entry of the runtime package that the generated module can import from', () => {
    const exports = JSON.parse(readFileSync(join(here, '..', '..', 'runtime', 'package.json'), 'utf8')).exports as Record<string, unknown>;
    expect(Object.keys(RUNTIME_ENTRIES).sort()).toEqual(Object.keys(exports).filter((entry) => entry !== '.').map((entry) => `@nogql/runtime${entry.slice(1)}`).sort());
  });

  it('rejects a module of your own that lacks what the generated module imports', async () => {
    const partial = project('partial', 'export function startQuery(): never { throw new Error(); }\n');
    await expect(Compiler.create(resolveConfig({ root: partial, schema: 'schema.graphql', runtime: './runtime', backend: 'typescript' }))).rejects.toThrow(
      'nogql: the runtime "./runtime" does not export useAction, startPages, refetch, errorsOf, isStale, Pages, PagesOptions, QueryErrorEntry, ' +
        'QueryOptions, RefetchOptions, QueryBoundary, which the generated module imports.',
    );
    const complete = project('complete', [
      'export function startQuery(): never { throw new Error(); }',
      'export const startPages = startQuery, refetch = startQuery, errorsOf = startQuery, isStale = startQuery, useAction = startQuery;',
      'export const QueryBoundary = startQuery;',
      'export type Pages<T> = { pages: T[] };',
      'export type PagesOptions = {};',
      'export type QueryErrorEntry = {};',
      'export type QueryOptions = {};',
      'export type RefetchOptions = {};',
    ].join('\n'));
    const compiler = await Compiler.create(resolveConfig({ root: complete, schema: 'schema.graphql', runtime: './runtime', backend: 'typescript' }));
    compiler.close();
  });
});
