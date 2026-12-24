/**
 * Data beside data: a copy with a member the code adds (`{ ...todo, owner: viewer }`), read through that member; the same
 * made by a call of a package (`assoc('author', viewer, todo)`), which is said; data a package takes at a type that is open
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
  'of copies mapped, taken apart': [`return list.map((t) => ({ ...t, owner: first.author })).map(({ owner, text }) => [text, owner?.name]);`],
  'of copies filtered by it': [`return list.map((t) => ({ ...t, owner: first.author })).filter((r) => r.owner?.name === key).length;`],
  'of the copy found': [`return list.map((t) => ({ ...t, owner: first.author })).find((r) => r.done)?.owner?.name;`],
  'of copies in a map': [`const by = new Map(list.map((t) => [t.id, { ...t, owner: first.author }])); return by.get(key)?.owner?.name;`],
  'of copies pushed in a loop': [`const out: (Todo & { owner: Todo['author'] })[] = []; for (const t of list) out.push({ ...t, owner: first.author }); return out.map((r) => r.owner?.name);`],
  'taken out of the copy': [`const { owner, text } = { ...list[0]!, owner: first.author }; return [text, owner?.name];`],
  'taken out of it whole': [`const { owner: by } = { ...list[0]!, owner: first.author! }; const { name } = by; return name;`],
  'of a rest of the copy': [`const c = { ...list[0]!, owner: first.author }; const { text, ...rest } = c; return [text, rest.owner?.name];`],
  'of a copy of the copy': [`const c = { ...list[0]!, owner: first.author }; const d = { ...c, n: 1 }; return d.owner?.name;`],
  'by a key': [`const c = { ...list[0]!, owner: first.author }; const at = 'owner' as const; return c[at]?.name;`],
  'by Object.assign': [`const c = Object.assign({}, list[0]!, { owner: first.author }); return c.owner?.name;`],
  'of a copy a function makes': [`return withOwner(list[0]!, first.author!).owner.name;`, `function withOwner(t: Todo, by: User) { return { ...t, owner: by }; }\n`],
  'of copies a function makes': [`return list.map((t) => withOwner(t, first.author!)).map((r) => r.owner.name);`, `const withOwner = (t: Todo, by: User) => ({ ...t, owner: by });\n`],
  'one of two': [`const c = key ? { ...list[0]!, owner: first.author } : { ...list[1]!, owner: null }; return c.owner?.name;`],
};
/** A copy handed to a function whose parameter is typed with the member: said there, never silent. */
const HANDED = [`const c = { ...list[0]!, owner: first.author! }; return ownerOf(c);`, `function ownerOf(t: Todo & { owner: User }) { return t.owner.name; }\n`] as const;
/** A call that puts data into a copy of other data under a name it is given. */
const PUT: Record<string, string> = {
  'under a field': `const c = assoc('author', first.author!, list[0]!); return [c.text, c.author.name];`,
  'under a field, not read': `return assoc('author', first.author!, list[0]!).text;`,
  'under a name of its own': `return add(list[0]!, 'owner', first.author!).text;`,
  'under a field, typed as a field of the data': `return set(list[0]!, 'author', first.author).author?.name;`,
};
/** Data a package takes where its type is open: an object of any keys, or computed from the rest of the call. */
const OPEN: Record<string, readonly [body: string, before?: string]> = {
  'in an object handed to a function of any object': [`return template('<%= todo.text %>')({ todo: first });`],
  'whole, for a computed type': [`return <Trans i18nKey="hello" values={first} />;`],
  'spread, for a computed type': [`return <Trans i18nKey="hello" values={{ ...first }} />;`],
  'held in a const, for a computed type': [`const values = { ...first }; return <Trans i18nKey="hello" values={values} />;`],
  'in an object, for a computed type': [`return <Trans i18nKey="hello" values={{ todo: first }} />;`],
  'beside a key that is no field': [`return say('hello', first);`],
};
/** Functions handed to a call that returns the function taking the data. */
const CURRIED: Record<string, readonly [body: string, before?: string]> = {
  'find, held': [`const found = R.find((t: Todo) => t.done)(list); return found?.id;`],
  'map': [`const texts = R.map((t: Todo) => t.text)(list); return texts.join();`],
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
const VM = "type VM = Todo & { name: string };\n";
const OWN: Record<string, readonly [body: string, before?: string]> = {
  'by a helper': ['const c = vm(first); return [c.name, c.done];', 'const vm = (t: Todo) => ({ ...t, name: t.text });\n'],
  'by a function declaration, a constant': ['const c = vm(first); return [c.name, c.done];', "function vm(t: Todo) { return { ...t, name: 'x' }; }\n"],
  'by a helper given to map': ['return list.map(vm).map((m) => [m.name, m.done]);', 'const vm = (t: Todo) => ({ ...t, name: t.text });\n'],
  'by a helper called in map, after a check': ['if (!first) return null; return list.map((t, i) => vm(t, i)).map((m) => [m.name, m.done]);', 'const vm = (t: Todo, i: number) => ({ ...t, name: i + t.text });\n'],
  'by a helper that says what it returns': ['const c = vm(first); return [c.name, c.done];', `${VM}const vm = (t: Todo): VM => ({ ...t, name: t.text });\n`],
  'read by a component typed with it': ['return <Show m={vm(first)} />;', `${VM}const vm = (t: Todo) => ({ ...t, name: t.text });\nfunction Show({ m }: { m: VM }) { return <p>{m.name}{String(m.done)}</p>; }\n`],
};
/** The same name on data that has no such value: still said. */
const CLAIMED: Record<string, readonly [body: string, before?: string]> = {
  'a cast': ['const c = vm(first); return c.name;', `${VM}const vm = (t: Todo) => t as VM;\n`],
  'a type predicate': ['return has(first) ? first.name : null;', `${VM}function has(t: Todo): t is VM { return 'name' in t; }\n`],
  'a field of the other type': ['const c = vm(first); return c.name;', "const vm = (t: Todo): Todo & Pick<User, 'name'> => ({ ...t, name: t.text });\n"],
};
/** Two components, each with a function `show` of its own, and the module's, handed on by name. */
const SHOWS = `import { startQuery, type Todo } from './graphql';
export function show(t: Todo) { return t.id; }
export function First() { const list = startQuery().todos({ limit: 1 }); const show = (t: Todo) => t.author?.name; return <p>{show(list[0]!)}</p>; }
export function Second() { const list = startQuery().todos({ limit: 2 }); const show = (t: Todo) => t.text; return <p>{show(list[0]!)}</p>; }
export function Third() { const list = startQuery().todos({ limit: 3 }); function show(t: Todo) { return String(t.done); } return <p>{show(list[0]!)}</p>; }
export function Fourth() { const list = startQuery().todos({ limit: 4 }); const show = (t: number) => t + 1; return <p>{show(list.length)}</p>; }
export function Row({ todo }: { todo: Todo }) { return <b>{todo.id}</b>; }
export function Sixth() { const list = startQuery().todos({ limit: 6 }); const Row = ({ todo, n }: { todo: Todo; n: number }) => <b>{todo.text}{n}</b>; return <p>{list.map((t) => <Row todo={t} n={1} />)}</p>; }
export function Seventh() { const list = startQuery().todos({ limit: 7 }); const Row = (props: { todo: Todo }) => <b>{String(props.todo.done)}</b>; return <p>{list.map((t) => <Row todo={t} />)}</p>; }
export function Fifth() { return <p>{startQuery().todos({ limit: 5 }).map(show)}</p>; }
`;
const cases = Object.entries({ ...ADDED, HANDED, ...OPEN, ...CURRIED, ...CLEAN, ...OWN, ...CLAIMED, ...Object.fromEntries(Object.entries(PUT).map(([name, body]) => [name, [body] as const])) });
const fileOf = (name: string) => `case${cases.findIndex(([each]) => each === name)}.tsx`;
const PACKAGES = {
  curried: 'export function find<T>(f: (a: T) => boolean, list: readonly T[]): T | undefined;\nexport function find<T>(f: (a: T) => boolean): (list: readonly T[]) => T | undefined;\n' +
    'export function map<T, U>(f: (a: T) => U): (list: readonly T[]) => U[];\n' +
    'export function assoc<T, U, K extends PropertyKey>(prop: K, val: T, obj: U): K extends keyof U ? U[K] extends T ? U : Record<K, T> & Omit<U, K> : U & Record<K, T>;\n' +
    'export function add<T, K extends PropertyKey, V>(data: T, prop: K, value: V): T & Record<K, V>;\n' +
    'export function set<T, K extends keyof T, V extends Required<T>[K]>(data: T, prop: K, value: V): Omit<T, K> & Record<K, V>;\n' +
    'export function template(text: string): (data?: object) => string;\n' +
    'declare const fp: { map<T, U>(f: (a: T) => U): (list: readonly T[]) => U[] };\nexport default fp;\n',
  trans: 'type Named<S> = S extends `${string}{{${infer V}}}${string}` ? Record<V, unknown> : {};\n' +
    'type Text<K, O extends { objects?: boolean }> = O["objects"] extends true ? object : K extends string ? string : never;\n' +
    'export function Trans<const K extends string, O extends { objects?: boolean } = {}, E = { title?: string }>(props: { i18nKey: K; options?: O; values?: Named<Text<K, O>> } & E): JSX.Element;\n' +
    'export function say<K extends string>(key: K, values: Named<K>): string;\n',
};

describe.each<BackendName>(['typescript', 'tsrs'])('data beside data, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-added-')));
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(join(root, 'src', 'jsx.d.ts'), 'declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }');
    writeFileSync(join(root, 'src', 'Shows.tsx'), SHOWS);
    for (const [name, types] of Object.entries(PACKAGES)) {
      mkdirSync(join(root, 'node_modules', name), { recursive: true });
      writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0', types: 'index.d.ts' }));
      writeFileSync(join(root, 'node_modules', name, 'index.d.ts'), types);
    }
    for (const [name, [body, before = '']] of cases) {
      writeFileSync(join(root, 'src', fileOf(name)), `import * as R from 'curried';
import fp, { add, assoc, set, template } from 'curried';
import { say, Trans } from 'trans';
import { startQuery, type Todo, type User } from './graphql';
${before}
export function Page({ id: key }: { id: string }) {
  const first = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
}
`);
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

  it.each(Object.keys(ADDED))('selects what is read of a member added to a copy where its value comes from: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations.filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`)).map((operation) => operation.document).join(' ').replace(/\s+/g, ' ');
    const at = [document.indexOf('todo('), document.indexOf('todos(')] as const;
    const [first, list] = at[0] < at[1] ? [document.slice(at[0], at[1]), document.slice(at[1])] : [document.slice(at[0]), document.slice(at[1], at[0])];
    expect(first).toMatch(/author (@include\(if: \$key\) )?\{ __typename (id )?name/);
    expect(list).not.toMatch(/\bauthor\b/);
  });

  it('says that a function typed with the member cannot be followed to its value', () => {
    expect(errors('HANDED')).toContain('TACTIQL1001');
  });

  it.each(Object.keys(PUT))('says that a call puts data into a copy of other data: %s', (name) => {
    const [only, ...more] = found(fileOf(name)).filter((diagnostic) => diagnostic.code !== 'TACTIQL1001');
    expect(more).toEqual([]);
    expect(`${only?.code}[${only?.recipe}]`).toBe('TACTIQL1352[write-the-object]');
    expect(only!.message).toContain(name === 'under a name of its own' ? '{ ...list[0]!, owner: first.author! }' : '{ ...list[0]!, author: first.author');
  });

  it.each(Object.keys(OPEN))('says that a package may read any field of data it is handed: %s', (name) => {
    expect(errors(name)).toEqual(['TACTIQL1352']);
  });

  it.each(Object.keys(CURRIED))('says a read that no query selects in a function a call takes before the data: %s', (name) => {
    expect(errors(name)).toEqual(['TACTIQL1020']);
  });

  it.each(Object.keys(CLEAN))('says nothing of %s', (name) => {
    expect(errors(name)).toEqual([]);
  });

  it.each(Object.keys(OWN))('takes a plain value added to a copy for the project\'s own, whatever other type has a field of that name: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations.filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`)).map((operation) => operation.document).join(' ');
    expect(document).toMatch(/\bdone\b/);
  });

  it.each(Object.keys(CLAIMED))('says that the data has no field of a name only its type claims: %s', (name) => {
    expect(errors(name)).toEqual([expect.stringMatching(/^TACTIQL(1001|1085)$/)]);
  });

  it('follows functions of one name in several components, each as its own', () => {
    expect(found('Shows.tsx').map((diagnostic) => diagnostic.message)).toEqual([]);
    const selected = (name: string) => checked.operations.find((operation) => operation.name === `Shows_${name}Query`)!.document.match(/\b(author|text|done)\b/g) ?? [];
    expect(['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh'].map(selected)).toEqual([['author'], ['text'], ['done'], [], [], ['text'], ['done']]);
  });
});
