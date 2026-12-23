/**
 * An object copied with its prototype and own members (`Object.create(Object.getPrototypeOf(error))`, then
 * `Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error))`) holds the functions the first one held: one
 * such copy anywhere in a project made each `this.member(todo)` an error. A copy given members of anything else may hold
 * any function, and stays one.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const VIEWS = {
  static: `class View { private static creator = (user: User | null) => user?.name; static rows(todos: readonly Todo[]) { return todos.map((todo) => this.creator(todo.author)); } }
export function names() { return View.rows(startQuery().todos({ limit: 5 })); }`,
  instance: `class View { private creator = (user: User | null) => user?.name; rows(todos: readonly Todo[]) { return todos.map((todo) => this.creator(todo.author)); } }
export function names() { return new View().rows(startQuery().todos({ limit: 5 })); }`,
};
const CREATE = 'const copy = Object.create(Object.getPrototypeOf(error));';
const clone = (body: string, parameters = 'error: object') => `export function clone(${parameters}): unknown { ${body} return copy; }`;

describe('an object copied with what it holds', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  async function compile(view: string, copying: string) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-clone-')));
    roots.push(root);
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(join(root, 'src', 'view.ts'), `import { startQuery, type Todo, type User } from './graphql';\n${view}\n`);
    writeFileSync(join(root, 'src', 'copy.ts'), `${copying}\n`);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
    try {
      const { diagnostics, operations } = compiler.check();
      return { codes: diagnostics.map((diagnostic) => diagnostic.code), document: operations.map((operation) => operation.document).join('\n') };
    } finally {
      compiler.close();
    }
  }

  const copies = {
    'by its descriptors': clone(`${CREATE} Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error)); delete copy.result;`),
    'by Object.assign': clone(`${CREATE} Object.assign(copy, error);`),
  };
  it.each(Object.entries(VIEWS).flatMap(([view, code]) => Object.entries(copies).map(([how, copy]) => [view, how, code, copy] as const)))(
    'does not change what a %s member runs, copied %s', async (_view, _how, code, copy) => {
      const { codes, document } = await compile(code, copy);
      expect(codes).toEqual([]);
      expect(document).toMatch(/\bname\b/);
    }, compileLimit(1));

  it.each(Object.entries({
    'the members of another object': clone(`${CREATE} Object.assign(copy, other);`, 'error: object, other: object'),
    'the descriptors of another object': clone(`${CREATE} Object.defineProperties(copy, Object.getOwnPropertyDescriptors(other));`, 'error: object, other: object'),
    'the members of two objects': clone(`${CREATE} Object.assign(copy, error, other);`, 'error: object, other: object'),
    'the prototype of another object': clone(`const copy = Object.create(Object.getPrototypeOf(other)); Object.assign(copy, error);`, 'error: object, other: object'),
    'the members of a parameter set again': clone(`${CREATE} error = other; Object.assign(copy, error);`, 'error: object, other: object'),
    'members under a name read at run time': clone(`${CREATE} Object.defineProperty(copy, key, value);`, 'error: object, key: string, value: PropertyDescriptor'),
  }))('still reports a member when a copy is given %s', async (_, copy) => {
    const { codes } = await compile(VIEWS.instance, copy);
    expect(codes).toContain('TACTIQL1055');
  }, compileLimit(1));
});
