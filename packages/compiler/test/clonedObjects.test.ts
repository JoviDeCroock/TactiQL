/**
 * An object copied with its prototype and own members (`Object.create(Object.getPrototypeOf(error))`, then
 * `Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error))`) holds the functions the first one held: one
 * such copy anywhere in a project made each `this.member(todo)` an error. A copy given members of anything else may hold
 * any function, and stays one. An object cast to a class, or that a function gives back, is what it was, not an instance.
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
const clone = (body: string, parameters = 'error: object') =>
  `export function clone(${parameters}): unknown { ${body} return copy; }`;

/** `Factory.make()` gives `made` for a Factory: `captionFor` of `other` reads the author, the class's own the text. */
const factory = (made: string, helper = '') => `const other = { captionFor: (item: Todo) => item.author?.name ?? '' };
${helper}
class Factory { private row = 1; static make(): Factory { return ${made}; } captionFor(item: Todo) { return item.text; } }
export function caption() { return Factory.make().captionFor(startQuery().todos({ limit: 1 })[0]!); }`;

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
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(
      join(root, 'src', 'view.ts'),
      `import { startQuery, type Todo, type User } from './graphql';\n${view}\n`,
    );
    writeFileSync(join(root, 'src', 'copy.ts'), `${copying}\n`);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
    try {
      const { diagnostics, operations } = compiler.check();
      return {
        codes: diagnostics.map((diagnostic) => diagnostic.code),
        document: operations.map((operation) => operation.document).join('\n'),
      };
    } finally {
      compiler.close();
    }
  }

  const copies = {
    'by its descriptors': clone(
      `${CREATE} Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error)); delete copy.result;`,
    ),
    'by Object.assign': clone(`${CREATE} Object.assign(copy, error);`),
  };
  it.each(
    Object.entries(VIEWS).flatMap(([view, code]) =>
      Object.entries(copies).map(([how, copy]) => [view, how, code, copy] as const),
    ),
  )(
    'does not change what a %s member runs, copied %s',
    async (_view, _how, code, copy) => {
      const { codes, document } = await compile(code, copy);
      expect(codes).toEqual([]);
      expect(document).toMatch(/\bname\b/);
    },
    compileLimit(1),
  );

  it.each(
    Object.entries({
      'the members of another object': clone(`${CREATE} Object.assign(copy, other);`, 'error: object, other: object'),
      'the descriptors of another object': clone(
        `${CREATE} Object.defineProperties(copy, Object.getOwnPropertyDescriptors(other));`,
        'error: object, other: object',
      ),
      'the members of two objects': clone(
        `${CREATE} Object.assign(copy, error, other);`,
        'error: object, other: object',
      ),
      'the prototype of another object': clone(
        `const copy = Object.create(Object.getPrototypeOf(other)); Object.assign(copy, error);`,
        'error: object, other: object',
      ),
      'the members of a parameter set again': clone(
        `${CREATE} error = other; Object.assign(copy, error);`,
        'error: object, other: object',
      ),
      'members under a name read at run time': clone(
        `${CREATE} Object.defineProperty(copy, key, value);`,
        'error: object, key: string, value: PropertyDescriptor',
      ),
    }),
  )(
    'still reports a member when a copy is given %s',
    async (_, copy) => {
      const { codes } = await compile(VIEWS.instance, copy);
      expect(codes).toContain('TACTIQL1055');
    },
    compileLimit(1),
  );

  it.each(
    Object.entries({
      'a cast': ['other as unknown as Factory'],
      'a copy cast': ['({ ...other }) as unknown as Factory'],
      'a function that gives back what it is given, typed any': [
        'back(other)',
        'function back(given: any): any { return given; }',
      ],
      'a function that gives back what it is given, of its type': [
        'back(other) as unknown as Factory',
        'const back = <T,>(given: T): T => given;',
      ],
    }),
  )(
    'runs what another object holds under the name, given for an instance by %s',
    async (_, [made, helper]) => {
      const { codes, document } = await compile(factory(made!, helper), '');
      expect(codes).toEqual([]);
      expect(document).toMatch(/\bname\b/);
      expect(document).not.toMatch(/\btext\b/);
    },
    compileLimit(1),
  );

  it.each(
    Object.entries({
      'a function that gives back what it is given, typed any': 'function back(given: any): any { return given; }',
      'a function that gives back what it is given, of its type': 'const back = <T,>(given: T): T => given;',
      'an object made of its prototype':
        'function back(given: Factory): Factory { return Object.create(Factory.prototype); }',
      'a function that does more with it': 'function back<T>(given: T): T { console.log(given); return given; }',
    }),
  )(
    'runs the method of an instance that comes through %s',
    async (_, helper) => {
      const { codes, document } = await compile(factory('back(new Factory())', helper), '');
      expect(codes).toEqual([]);
      expect(document).toMatch(/\btext\b/);
    },
    compileLimit(1),
  );

  it.each(
    Object.entries({
      'a copy made in two steps': [
        'back(other) as Factory',
        clone(`${CREATE} Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error));`).replace(
          'export function clone',
          'function back',
        ),
      ],
      'a copy made in one': [
        'back(other) as Factory',
        'function back(given: object) { return Object.create(Object.getPrototypeOf(given), Object.getOwnPropertyDescriptors(given)); }',
      ],
      'a function given any object': [
        'back(other) as Factory',
        'function back(given: object): any { console.log(given); return given; }',
      ],
      'a function given anything': [
        'back(other)',
        'function back(given: any): any { console.log(given); return given; }',
      ],
    }),
  )(
    'says so where an instance may be another object: %s',
    async (_, [made, helper]) => {
      const { codes } = await compile(factory(made!, helper), '');
      expect(codes).toEqual(['TACTIQL1055']);
    },
    compileLimit(1),
  );
});
