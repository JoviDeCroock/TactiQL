/**
 * Data beside data: a copy with a member the code adds (`{ ...todo, owner: viewer }`), read through that member; the same
 * made by a call of a package (`assoc('author', viewer, todo)`), or given by a path (`get(copy, 'owner.name')`); data a package takes at a type that is open
 * only in the call; a function handed to a call that returns the one taking the data (`find((t: Todo) => t.done)(todos)`);
 * and functions of one name in two components.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

/** Programs that read `name` of the author of `first` through a member added to a copy of an item of `list`: selected on `first`, and only there. */
const ADDED: Record<string, readonly [body: string, before?: string]> = {
  'read of the copy': [`const c = { ...list[0]!, owner: first.author }; return [c.text, c.owner?.name];`],
  'written before the spread': [`const c = { owner: first.author, ...list[0]! }; return c.owner?.name;`],
  'in an object of its own': [`const c = { ...list[0]!, meta: { by: first.author, n: 1 } }; return c.meta.by?.name;`],
  'in a list': [`const c = { ...list[0]!, owners: [first.author!] }; return c.owners.map((each) => each.name);`],
  'a list of data': [`const c = { ...list[0]!, others: [first] }; return c.others.map((each) => each.author?.name);`],
  'of copies mapped': [`return list.map((t) => ({ ...t, owner: first.author })).map((r) => r.owner?.name);`],
  'of copies mapped, taken apart': [
    `return list.map((t) => ({ ...t, owner: first.author })).map(({ owner, text }) => [text, owner?.name]);`,
  ],
  'of copies filtered by it': [
    `return list.map((t) => ({ ...t, owner: first.author })).filter((r) => r.owner?.name === key).length;`,
  ],
  'of the copy found': [`return list.map((t) => ({ ...t, owner: first.author })).find((r) => r.done)?.owner?.name;`],
  'of copies in a map': [
    `const by = new Map(list.map((t) => [t.id, { ...t, owner: first.author }])); return by.get(key)?.owner?.name;`,
  ],
  'of copies pushed in a loop': [
    `const out: (Todo & { owner: Todo['author'] })[] = []; for (const t of list) out.push({ ...t, owner: first.author }); return out.map((r) => r.owner?.name);`,
  ],
  'taken out of the copy': [
    `const { owner, text } = { ...list[0]!, owner: first.author }; return [text, owner?.name];`,
  ],
  'taken out of it whole': [
    `const { owner: by } = { ...list[0]!, owner: first.author! }; const { name } = by; return name;`,
  ],
  'of a rest of the copy': [
    `const c = { ...list[0]!, owner: first.author }; const { text, ...rest } = c; return [text, rest.owner?.name];`,
  ],
  'of a copy of the copy': [
    `const c = { ...list[0]!, owner: first.author }; const d = { ...c, n: 1 }; return d.owner?.name;`,
  ],
  'by a key': [`const c = { ...list[0]!, owner: first.author }; const at = 'owner' as const; return c[at]?.name;`],
  'by Object.assign': [`const c = Object.assign({}, list[0]!, { owner: first.author }); return c.owner?.name;`],
  'of a copy a function makes': [
    `return withOwner(list[0]!, first.author!).owner.name;`,
    `function withOwner(t: Todo, by: User) { return { ...t, owner: by }; }\n`,
  ],
  'of copies a function makes': [
    `return list.map((t) => withOwner(t, first.author!)).map((r) => r.owner.name);`,
    `const withOwner = (t: Todo, by: User) => ({ ...t, owner: by });\n`,
  ],
  'one of two': [
    `const c = key ? { ...list[0]!, owner: first.author } : { ...list[1]!, owner: null }; return c.owner?.name;`,
  ],
};
/** The same read by a path a package is given (lodash's, match-sorter's, Fuse's, AG Grid's and remeda's types). */
const ROWS = 'const rows = list.map((t) => ({ ...t, owner: first.author! }));';
const BY_PATH: Record<string, string> = {
  'a path': `return get({ ...list[0]!, owner: first.author! }, 'owner.name');`,
  'a path into a const': `const c = { ...list[0]!, owner: first.author! }; return get(c, 'owner.name');`,
  'a path as a list': `const c = { ...list[0]!, owner: first.author! }; return get(c, ['owner', 'name']);`,
  'a path through an object of its own': `const c = { ...list[0]!, meta: { by: first.author!, n: 1 } }; return get(c, 'meta.by.name');`,
  'a path through a list of its own': `const c = { ...list[0]!, owners: [first.author!] }; return get(c, 'owners[0].name');`,
  'a path of one of two copies': `const c = key ? { ...list[0]!, owner: first.author! } : { ...list[1]!, owner: null }; return get(c, 'owner.name');`,
  'the key of the member': `const c = { ...list[0]!, owner: first.author! }; return get(c, 'owner').name;`,
  'rows sorted': `${ROWS} return sortBy(rows, 'owner.name').length;`,
  'rows sorted by two': `${ROWS} return sortBy(rows, ['owner.name', 'text']).length;`,
  'rows mapped': `${ROWS} return pluck(rows, 'owner.name');`,
  'rows matched by a pair': `${ROWS} return findBy(rows, ['owner.name', 'x'])?.id;`,
  'rows matched by an object': `${ROWS} return findBy(rows, { owner: { name: 'x' } })?.id;`,
  'keys of a search': `${ROWS} return matchSorter(rows, 'x', { keys: ['owner.name'] }).length;`,
  'keys of a search in objects': `${ROWS} return new Index(rows, { keys: [{ name: ['owner', 'name'], weight: 1 }] }).size;`,
  'columns of a grid': `${ROWS} return <Grid rowData={rows} columnDefs={[{ field: 'text' }, { field: 'owner.name' }]} />;`,
  'a key for each step': `const c = { ...list[0]!, owner: first.author! }; return prop(c, 'owner', 'name');`,
};
/** What a call names of the data and what stands beside its keys: each selected, nothing said. */
const STEPS: Record<string, readonly [body: string, reads: RegExp]> = {
  'a key for each step': [`return prop(first, 'author', 'todos', 0, 'done');`, /author \{ [^}]*todos \{ [^}]*done/],
  'the value for a path that leads nowhere': [`return pathOr(first, ['author', 'name'], 'x');`, /author \{ [^}]*name/],
  'keys of a search': [
    `return matchSorter(list, 'x', { keys: ['author.name', { key: 'done' }] }).length;`,
    /author \{ [^}]*name[^}]*\} done/,
  ],
  'two fields to sort by, the first an object': [
    `return sortBy(list, ['author', 'done']).length;`,
    /author \{ [^}]*\} done/,
  ],
  'a plain member of a copy': [`return get({ ...first, rank: 1, text: first.text }, 'rank');`, /text/],
};
/** A key of a search known only when the program runs: said. */
const RUNTIME = `return matchSorter(list, 'x', { keys: [key] }).length;`;
/** A path past a member the code added that no field of its type continues. */
const MISSPELT = `const c = { ...list[0]!, owner: first.author! }; return get(c, 'owner.nam');`;
/** A copy handed to a function whose parameter is typed with the member: said there, never silent. */
const HANDED = [
  `const c = { ...list[0]!, owner: first.author! }; return ownerOf(c);`,
  `function ownerOf(t: Todo & { owner: User }) { return t.owner.name; }\n`,
] as const;
/** A call that puts data into a copy of other data under a name it is given: followed as `{ ...data, name: value }`. */
const PUT: Record<string, readonly [body: string, first: string, list: string]> = {
  'under a field': [
    `const c = assoc('author', first.author!, list[0]!); return [c.text, c.author.name];`,
    'author name',
    'text',
  ],
  'under a field, not read': [`return assoc('author', first.author!, list[0]!).text;`, 'author', 'text'],
  'under a name of its own': [
    `const c = add(list[0]!, 'owner', first.author!); return [c.text, c.owner.name];`,
    'author name',
    'text',
  ],
  'under a field, typed as a field of the data': [
    `const c = set(list[0]!, 'author', first.author); return [c.text, c.author?.name];`,
    'author name',
    'text',
  ],
  'on each item': [
    `return list.map((t) => assoc('owner', first.author!, t)).map((c) => [c.text, c.owner.name]);`,
    'author name',
    'text',
  ],
  'read by a path': [`return get(add(list[0]!, 'owner', first.author!), 'owner.name');`, 'author name', ''],
};
/** The same where both are of one type, which does not say which is under the name: said. */
const PUT_SAME = `return assoc('parent', first, list[0]!).parent.text;`;
/** A text with a field's name in it, beside the data: no misspelt key. */
const TEMPLATE = `return fill('{text}', first);`;
/** Data a package takes where its type is open: an object of any keys, or computed from the rest of the call. */
const OPEN: Record<string, readonly [body: string, before?: string]> = {
  'in an object handed to a function of any object': [`return template('<%= todo.text %>')({ todo: first });`],
  'whole, for a computed type': [`return <Trans i18nKey="hello" values={first} />;`],
  'spread, for a computed type': [`return <Trans i18nKey="hello" values={{ ...first }} />;`],
  'held in a const, for a computed type': [
    `const values = { ...first }; return <Trans i18nKey="hello" values={values} />;`,
  ],
  'in an object, for a computed type': [`return <Trans i18nKey="hello" values={{ todo: first }} />;`],
  'beside a key that is no field': [`return say('hello', first);`],
};
/** Functions handed to a call that returns the function taking the data. */
const CURRIED: Record<string, readonly [body: string, before?: string]> = {
  'find, held': [`const found = R.find((t: Todo) => t.done)(list); return found?.id;`],
  map: [`const texts = R.map((t: Todo) => t.text)(list); return texts.join();`],
  'kept in a const': [`const pick = R.find((t: Todo) => t.done); return pick(list)?.id;`],
  'map of a default import': [`const texts = fp.map((t: Todo) => t.text)(list); return texts.join();`],
};
/** The same calls with nothing lost: names a call writes, plain values, a function beside the data. */
const CLEAN: Record<string, readonly [body: string, before?: string]> = {
  'a plain value under a name of its own': [`const c = add(list[0]!, 'n', 1); return [c.text, c.n];`],
  'a plain value under a field': [`const c = assoc('text', 'x', list[0]!); return [c.done, c.text];`],
  'plain values for a computed type': [`return <Trans i18nKey="hello" values={{ text: first.text }} />;`],
  'the data beside the function': [`return R.find((t: Todo) => t.done, list)?.id;`],
};
/**
 * A plain value the project adds to a copy, under a name the data's type does not have and another schema type does (`name`
 * of a user, on a copy of a todo): the project's own, with what is read of the copy itself (`done`) still fetched.
 */
const VM = 'type VM = Todo & { name: string };\n';
const OWN: Record<string, readonly [body: string, before?: string]> = {
  'by a helper': [
    'const c = vm(first); return [c.name, c.done];',
    'const vm = (t: Todo) => ({ ...t, name: t.text });\n',
  ],
  'by a function declaration, a constant': [
    'const c = vm(first); return [c.name, c.done];',
    "function vm(t: Todo) { return { ...t, name: 'x' }; }\n",
  ],
  'by a helper given to map': [
    'return list.map(vm).map((m) => [m.name, m.done]);',
    'const vm = (t: Todo) => ({ ...t, name: t.text });\n',
  ],
  'by a helper called in map, after a check': [
    'if (!first) return null; return list.map((t, i) => vm(t, i)).map((m) => [m.name, m.done]);',
    'const vm = (t: Todo, i: number) => ({ ...t, name: i + t.text });\n',
  ],
  'by a helper that says what it returns': [
    'const c = vm(first); return [c.name, c.done];',
    `${VM}const vm = (t: Todo): VM => ({ ...t, name: t.text });\n`,
  ],
  'read by a component typed with it': [
    'return <Show m={vm(first)} />;',
    `${VM}const vm = (t: Todo) => ({ ...t, name: t.text });\nfunction Show({ m }: { m: VM }) { return <p>{m.name}{String(m.done)}</p>; }\n`,
  ],
};
/** The same name on data that has no such value: still said. */
const CLAIMED: Record<string, readonly [body: string, before?: string]> = {
  'a cast': ['const c = vm(first); return c.name;', `${VM}const vm = (t: Todo) => t as VM;\n`],
  'a type predicate': [
    'return has(first) ? first.name : null;',
    `${VM}function has(t: Todo): t is VM { return 'name' in t; }\n`,
  ],
  'a field of the other type': [
    'const c = vm(first); return c.name;',
    "const vm = (t: Todo): Todo & Pick<User, 'name'> => ({ ...t, name: t.text });\n",
  ],
};
/** Two components, each with a function `show` of its own, and the module's, handed on by name. */
const SHOWS = `import { useMemo } from 'react';
import { startQuery, type Todo } from './graphql';
export function show(t: Todo) { return t.id; }
export function First() { const list = startQuery().todos({ limit: 1 }); const show = (t: Todo) => t.author?.name; return <p>{show(list[0]!)}</p>; }
export function Second() { const list = startQuery().todos({ limit: 2 }); const show = (t: Todo) => t.text; return <p>{show(list[0]!)}</p>; }
export function Third() { const list = startQuery().todos({ limit: 3 }); function show(t: Todo) { return String(t.done); } return <p>{show(list[0]!)}</p>; }
export function Fourth() { const list = startQuery().todos({ limit: 4 }); const show = (t: number) => t + 1; return <p>{show(list.length)}</p>; }
export function Row({ todo }: { todo: Todo }) { return <b>{todo.id}</b>; }
export function Sixth() { const list = startQuery().todos({ limit: 6 }); const Row = ({ todo, n }: { todo: Todo; n: number }) => <b>{todo.text}{n}</b>; return <p>{list.map((t) => <Row todo={t} n={1} />)}</p>; }
export function Seventh() { const list = startQuery().todos({ limit: 7 }); const Row = (props: { todo: Todo }) => <b>{String(props.todo.done)}</b>; return <p>{list.map((t) => <Row todo={t} />)}</p>; }
export function Eighth() { const list = startQuery().todos({ limit: 8 }); const pick = useMemo(() => (t: Todo) => t.done, []); return <p>{list.filter(pick).length}</p>; }
export function Ninth() { const list = startQuery().todos({ limit: 9 }); const pick = useMemo(() => (t: Todo) => t.text === '', []); return <p>{list.filter(pick).length}</p>; }
export function Tenth() { const list = startQuery().todos({ limit: 10 }); const pick = useMemo(() => { return (t: Todo) => !!t.author?.name; }, []); return <p>{list.filter(pick).length}</p>; }
export function Fifth() { return <p>{startQuery().todos({ limit: 5 }).map(show)}</p>; }
`;
const cases = Object.entries({
  ...ADDED,
  HANDED,
  ...OPEN,
  ...CURRIED,
  ...CLEAN,
  ...OWN,
  ...CLAIMED,
  MISSPELT: [MISSPELT] as const,
  RUNTIME: [RUNTIME] as const,
  ...Object.fromEntries(Object.entries(BY_PATH).map(([name, body]) => [`by path: ${name}`, [body] as const])),
  ...Object.fromEntries(Object.entries(STEPS).map(([name, [body]]) => [`step: ${name}`, [body] as const])),
  PUT_SAME: [PUT_SAME] as const,
  TEMPLATE: [TEMPLATE] as const,
  ...Object.fromEntries(Object.entries(PUT).map(([name, [body]]) => [name, [body] as const])),
});
const fileOf = (name: string) => `case${cases.findIndex(([each]) => each === name)}.tsx`;
const PACKAGES = {
  curried:
    'export function find<T>(f: (a: T) => boolean, list: readonly T[]): T | undefined;\nexport function find<T>(f: (a: T) => boolean): (list: readonly T[]) => T | undefined;\n' +
    'export function map<T, U>(f: (a: T) => U): (list: readonly T[]) => U[];\n' +
    'export function assoc<T, U, K extends PropertyKey>(prop: K, val: T, obj: U): K extends keyof U ? U[K] extends T ? U : Record<K, T> & Omit<U, K> : U & Record<K, T>;\n' +
    'export function add<T, K extends PropertyKey, V>(data: T, prop: K, value: V): T & Record<K, V>;\n' +
    'export function set<T, K extends keyof T, V extends Required<T>[K]>(data: T, prop: K, value: V): Omit<T, K> & Record<K, V>;\n' +
    'export function template(text: string): (data?: object) => string;\n' +
    'declare const fp: { map<T, U>(f: (a: T) => U): (list: readonly T[]) => U[] };\nexport default fp;\n',
  paths: `type Many<T> = T | readonly T[];
type PropertyName = string | number | symbol;
type PropertyPath = Many<PropertyName>;
type PartialShallow<T> = { [P in keyof T]?: T[P] extends object ? object : T[P] };
type Iteratee<T> = ((value: T) => unknown) | PropertyName | [PropertyName, any] | PartialShallow<T>;
export function get<T extends object, K extends keyof T>(object: T, path: K | [K]): T[K];
export function get<T extends object, K1 extends keyof T, K2 extends keyof T[K1]>(object: T, path: [K1, K2]): T[K1][K2];
export function get<T, P extends string>(data: T, path: P): string extends P ? any : FieldAt<T, P>;
export function get(object: any, path: PropertyPath, defaultValue?: any): any;
type FieldAt<T, P extends string> = P extends \`\${infer L}.\${infer R}\` ? L extends keyof T ? FieldAt<NonNullable<T[L]>, R> : undefined : P extends keyof T ? T[P] : undefined;
export function sortBy<T>(list: readonly T[], ...by: Many<Iteratee<T>>[]): T[];
export function pluck<T, K extends keyof T>(list: readonly T[], key: K): T[K][];
export function pluck<T>(list: readonly T[], key?: string): any[];
export function findBy<T>(list: readonly T[], by?: Iteratee<T>): T | undefined;
export function matchSorter<T>(items: readonly T[], value: string, options?: { keys?: readonly (string | ((item: T) => string) | { key: string | ((item: T) => string); threshold?: number })[] }): T[];
export class Index<T> { constructor(list: readonly T[], options?: { keys?: (string | string[] | { name: string | string[]; weight?: number })[] }); size: number; }
type DeepKeys<T> = T extends object ? { [K in keyof T & string]: K | \`\${K}.\${string}\` }[keyof T & string] : never;
export function Grid<T>(props: { rowData: T[]; columnDefs: { field?: DeepKeys<T>; headerName?: string }[] }): JSX.Element;
type Step<T, K> = T extends unknown ? K extends keyof T ? T[K] : undefined : never;
type StepsTo<T, P extends readonly unknown[]> = P extends readonly [infer K, ...infer R] ? StepsTo<Step<T, K>, R> : T;
type KeysAfter<T, P extends readonly unknown[]> = StepsTo<T, P> extends infer U ? U extends unknown ? keyof U : never : never;
type Reached<T, P extends readonly unknown[]> = StepsTo<T, P>;
export function prop<T, K0 extends KeysAfter<T, []>, K1 extends KeysAfter<T, [K0]>>(data: T, key0: K0, key1: K1): Reached<T, [K0, K1]>;
export function prop<T, K0 extends keyof T, K1 extends keyof NonNullable<T[K0]>, K2 extends keyof NonNullable<NonNullable<T[K0]>[K1]>, K3 extends keyof NonNullable<NonNullable<NonNullable<T[K0]>[K1]>[K2]>>(data: T, key0: K0, key1: K1, key2: K2, key3: K3): NonNullable<NonNullable<NonNullable<T[K0]>[K1]>[K2]>[K3];
type PathValue<T, A extends keyof T, B extends keyof NonNullable<T[A]>> = NonNullable<T[A]>[B];
export function pathOr<T, A extends keyof T, B extends keyof NonNullable<T[A]>>(data: T, path: readonly [A, B], defaultValue: PathValue<T, A, B>): PathValue<T, A, B>;
`,
  react: 'export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;\n',
  trans:
    'type Named<S> = S extends `${string}{{${infer V}}}${string}` ? Record<V, unknown> : {};\n' +
    'type Text<K, O extends { objects?: boolean }> = O["objects"] extends true ? object : K extends string ? string : never;\n' +
    'export function Trans<const K extends string, O extends { objects?: boolean } = {}, E = { title?: string }>(props: { i18nKey: K; options?: O; values?: Named<Text<K, O>> } & E): JSX.Element;\n' +
    'export function say<K extends string>(key: K, values: Named<K>): string;\n' +
    'export function fill<K extends string>(template: K, values?: K extends `${string}{${string}` ? Record<string, unknown> : {}): string;\n',
};

describe.each<BackendName>(['typescript', 'tsrs'])('data beside data, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-added-')));
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(
      join(root, 'src', 'jsx.d.ts'),
      'declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }',
    );
    writeFileSync(join(root, 'src', 'Shows.tsx'), SHOWS);
    for (const [name, types] of Object.entries(PACKAGES)) {
      mkdirSync(join(root, 'node_modules', name), { recursive: true });
      writeFileSync(
        join(root, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', types: 'index.d.ts' }),
      );
      writeFileSync(join(root, 'node_modules', name, 'index.d.ts'), types);
    }
    for (const [name, [body, before = '']] of cases) {
      writeFileSync(
        join(root, 'src', fileOf(name)),
        `import * as R from 'curried';
import fp, { add, assoc, set, template } from 'curried';
import { findBy, get, Grid, Index, matchSorter, pathOr, pluck, prop, sortBy } from 'paths';
import { fill, say, Trans } from 'trans';
import { startQuery, type Todo, type User } from './graphql';
${before}
export function Page({ id: key }: { id: string }) {
  const first = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
}
`,
      );
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(5));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const found = (file: string) => checked.diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/${file}`));
  const errors = (name: string) => found(fileOf(name)).map((diagnostic) => diagnostic.code);

  it.each([...Object.keys(ADDED), ...Object.keys(BY_PATH).map((name) => `by path: ${name}`)])(
    'selects what is read of a member added to a copy where its value comes from: %s',
    (name) => {
      expect(errors(name)).toEqual([]);
      const document = checked.operations
        .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
        .map((operation) => operation.document)
        .join(' ')
        .replace(/\s+/g, ' ');
      const at = [document.indexOf('todo('), document.indexOf('todos(')] as const;
      const [first, list] =
        at[0] < at[1]
          ? [document.slice(at[0], at[1]), document.slice(at[1])]
          : [document.slice(at[0]), document.slice(at[1], at[0])];
      expect(first).toMatch(/author (@include\(if: \$key\) )?\{ __typename (id )?name/);
      expect(list).not.toMatch(/\bauthor\b/);
    },
  );

  it.each(Object.keys(STEPS))(
    'selects what a call names of the data and says nothing of what stands beside its keys: %s',
    (name) => {
      expect(found(fileOf(`step: ${name}`)).map((diagnostic) => diagnostic.message)).toEqual([]);
      const document = checked.operations
        .filter((operation) => operation.file?.endsWith(`/${fileOf(`step: ${name}`)}`))
        .map((operation) => operation.document)
        .join(' ')
        .replace(/\s+/g, ' ');
      expect(document).toMatch(STEPS[name]![1]);
    },
  );

  it('says that a path past an added member names no field', () => {
    expect(found(fileOf('MISSPELT')).map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('"owner.nam" of "c" by key, and "nam" is no field of User'),
    ]);
  });

  it('says that a key of a search known only when the program runs names a field it cannot see', () => {
    expect(errors('RUNTIME')).toEqual(['TACTIQL1013']);
  });

  it('says that a function typed with the member cannot be followed to its value', () => {
    expect(errors('HANDED')).toContain('TACTIQL1001');
  });

  it.each(Object.keys(PUT))(
    'follows data a call puts into a copy of other data, as the object it makes: %s',
    (name) => {
      expect(found(fileOf(name)).map((diagnostic) => diagnostic.message)).toEqual([]);
      const document = checked.operations
        .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
        .map((operation) => operation.document)
        .join(' ')
        .replace(/\s+/g, ' ');
      const at = [document.indexOf('todo('), document.indexOf('todos(')] as const;
      const parts =
        at[0] < at[1]
          ? [document.slice(at[0], at[1]), document.slice(at[1])]
          : [document.slice(at[0]), document.slice(at[1], at[0])];
      expect(parts.map((part) => (part.match(/\b(author|name|text|owner)\b/g) ?? []).join(' '))).toEqual(
        PUT[name]!.slice(1),
      );
    },
  );

  it('says that a call puts data into a copy of data of the same type', () => {
    const said = found(fileOf('PUT_SAME')).filter((diagnostic) => diagnostic.code === 'TACTIQL1352');
    expect(said.map((diagnostic) => diagnostic.recipe)).toContain('write-the-object');
    expect(said[0]!.message).toContain('{ ...list[0]!, parent: first }');
  });

  it("takes a template with a field's name in it for no misspelt key", () => {
    expect(errors('TEMPLATE')).toContain('TACTIQL1352');
    expect(errors('TEMPLATE')).not.toContain('TACTIQL1019');
  });

  it.each(Object.keys(OPEN))('says that a package may read any field of data it is handed: %s', (name) => {
    expect(errors(name)).toEqual(['TACTIQL1352']);
  });

  it.each(Object.keys(CURRIED))(
    'says a read that no query selects in a function a call takes before the data: %s',
    (name) => {
      expect(errors(name)).toEqual(['TACTIQL1020']);
    },
  );

  it.each(Object.keys(CLEAN))('says nothing of %s', (name) => {
    expect(errors(name)).toEqual([]);
  });

  it.each(Object.keys(OWN))(
    "takes a plain value added to a copy for the project's own, whatever other type has a field of that name: %s",
    (name) => {
      expect(errors(name)).toEqual([]);
      const document = checked.operations
        .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
        .map((operation) => operation.document)
        .join(' ');
      expect(document).toMatch(/\bdone\b/);
    },
  );

  it.each(Object.keys(CLAIMED))('says that the data has no field of a name only its type claims: %s', (name) => {
    expect(errors(name)).toEqual([expect.stringMatching(/^TACTIQL(1001|1085)$/)]);
  });

  it('follows functions of one name in several components, each as its own', () => {
    expect(found('Shows.tsx').map((diagnostic) => diagnostic.message)).toEqual([]);
    const selected = (name: string) =>
      checked.operations
        .find((operation) => operation.name === `Shows_${name}Query`)!
        .document.match(/\b(author|text|done)\b/g) ?? [];
    expect(
      ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'].map(selected),
    ).toEqual([['author'], ['text'], ['done'], [], [], ['text'], ['done'], ['done'], ['text'], ['author']]);
  });
});
