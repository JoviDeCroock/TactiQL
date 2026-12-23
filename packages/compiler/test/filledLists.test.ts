/**
 * Data put into a list, Map, Set or record after it is made (`rows.push(todo)`): what reads the container is selected on
 * what is put in too. It was followed only into one written out (`[...todos]`, `new Map()`): `todos.filter(...)`, a list
 * a helper or `useMemo` gave back, one filled through `rows?.push(todo)` or by a function whose parameter has the list's
 * name selected nothing on the todo put in, and nothing was said. Where something else may read it (a cast readonly list,
 * a list inside an object of another list, an immer draft) it is an error at the data.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

/** Programs that put `first` into `rows` and read `text` of what `rows` holds: the body, and what stands before the component. */
type Programs = Record<string, readonly [body: string, before?: string]>;
const FOLLOWED: Programs = {
  'what filter gives': ['const rows = list.filter((t) => t.id); rows.push(first);'],
  'what slice gives': ['const rows = list.slice(); rows.push(first);'],
  'what concat gives': ['const rows = list.concat([]); rows.push(first);'],
  'what map gives': ['const rows = list.map((t) => t); rows.push(first);'],
  'what flat gives': ['const rows = [[...list]].flat(); rows.push(first);'],
  'what toSorted gives': ['const rows = list.toSorted(() => 1); rows.push(first);'],
  'Array.from': ['const rows = Array.from(list); rows.push(first);'],
  'structuredClone': ['const rows = structuredClone(list) as Todo[]; rows.push(first);'],
  'Object.assign onto a list': ['const rows = Object.assign([] as Todo[], list); rows.push(first);'],
  'a list made there, sorted': ['const rows = [...list].sort((a, b) => (a.id < b.id ? 1 : -1)); rows.push(first);'],
  'a list made there, reversed': ['const rows = [...list].reverse(); rows.unshift(first);'],
  'one of two lists made there': ['const rows = list.length ? [...list] : []; rows.push(first);'],
  'a list a function of the module makes': ['const rows = copy(list); rows.push(first);', 'function copy(l: readonly Todo[]) { return [...l]; }\n'],
  'a list a function called there makes': ['const rows = (() => [...list])(); rows.push(first);'],
  'a list useMemo keeps': ['const rows = useMemo(() => [...list], [list]); rows.push(first);'],
  'a list filled in useMemo': ['const rows = useMemo(() => { const made = list.slice(); made.push(first); return made; }, [list, first]);'],
  'a list taken out of a pattern': ['const [rows] = [[...list]]; rows!.push(first);'],
  'one of the lists a function gives': ['const [done, open] = split(list); done.push(first); const rows = done.concat(open);', 'function split(l: readonly Todo[]) { return [l.filter((t) => t.done), l.filter((t) => !t.done)] as const; }\n'],
  'an optional push': ['const rows: Todo[] | undefined = [...list]; rows?.push(first);'],
  'a push past !': ['const rows: Todo[] | undefined = [...list]; rows!.push(first);'],
  'a function whose parameter has the name of the list': ['const rows = [...list]; put(rows, first);', 'function put(rows: Todo[], t: Todo) { rows.push(t); }\n'],
  'a function given more than one': ['const rows = [...list]; putAll(rows, first);', 'function putAll(into: Todo[], ...ts: Todo[]) { into.push(...ts); }\n'],
  'a function that puts in from a callback': ['const rows = [...list]; putAll(rows, [first]);', 'function putAll(into: Todo[], ts: readonly Todo[]) { ts.forEach((t) => into.push(t)); }\n'],
  'a list another name holds': ['const kept = [...list]; const rows = kept; kept.push(first);'],
  'either of two lists': ['const a = [...list]; const b = [...list]; (first.done ? a : b).push(first); const rows = [...a, ...b];'],
  'lists in a record by name': ['const by: Record<string, Todo[]> = {}; (by.open ??= []).push(first); const rows = Object.values(by).flat();'],
  'a list of a record by name': ['const by: Record<string, Todo[]> = {}; by.open = []; by.open!.push(first); const rows = by.open!;'],
  'lists of Object.groupBy': [`const by = Object.groupBy(list, (t) => (t.done ? 'a' : 'b')) as Record<string, Todo[]>; by.a!.push(first); const rows = by.a!;`],
  'lists in a Map, taken out': [`const by = new Map([['a', [...list]]]); for (const each of by.values()) each.push(first); const rows = by.get('a')!;`],
  'lists in a Map, made when missing': [`const by = new Map<string, Todo[]>(); let at = by.get('a'); if (!at) { at = []; by.set('a', at); } at.push(first); const rows = [...by.values()].flat();`],
  'lists in an object, by a key chosen there': [`const by = { open: [] as Todo[], done: [] as Todo[] }; by[first.done ? 'done' : 'open'].push(first); const rows = [...by.open, ...by.done];`],
  'the lists a reduce starts from': ['const by = list.reduce<{ open: Todo[]; done: Todo[] }>((to, t) => { (t.done ? to.done : to.open).push(t); to.open.push(first); return to; }, { open: [], done: [] }); const rows = by.open;'],
  'the lists a reduce starts from, taken apart': ['const { open: rows } = list.reduce<{ open: Todo[]; done: Todo[] }>((to) => { to.open.push(first); return to; }, { open: [], done: [] });'],
  'a list set in a reducer of state': ['const [rows, setRows] = useState<Todo[]>([]); const add = () => setRows((was) => { const next = was.slice(); next.unshift(first); return next; });'],
  'rows made of the data': ['const made = list.map((todo) => ({ todo, open: false })); made.push({ todo: first, open: true }); const rows = made.map((each) => each.todo);'],
  'rows made of the data, one replaced': ['const made = list.map((todo) => ({ todo, open: false })); made[0] = { todo: first, open: true }; const rows = made.map((each) => each.todo);'],
  'items sorted by a swap': ['const rows = [...list, first]; [rows[0], rows[1]] = [rows[1]!, rows[0]!];'],
};
const REPORTED: Programs = {
  'a readonly list cast': ['(list as Todo[]).push(first); const rows = list;'],
  'a readonly list cast, under a name': ['const made = list as Todo[]; made.push(first); const rows = list;'],
  'a readonly list cast, handed to a function that fills it': ['put(list as Todo[], first); const rows = list;', 'function put(into: Todo[], t: Todo) { into.push(t); }\n'],
  'a readonly list cast, handed to a function of another module': ['add(list as Todo[], first); const rows = list;', `import { add } from './helpers';\n`],
  'a list in an object, cast': ['const holder = { rows: list as Todo[] }; holder.rows.push(first); const { rows } = holder;'],
  'a list two objects down': ['const holder = { all: { rows: [...list] } }; holder.all.rows.push(first); const { rows } = holder.all;'],
  'a list in an item of a list': [`const sections = [{ title: 'a', rows: [...list] }]; sections[0]!.rows.push(first); const rows = sections[0]!.rows;`],
  'a list in the last item of a list': [`const sections = [{ title: 'a', rows: [...list] }]; const last = sections[sections.length - 1]!; last.rows.push(first); const rows = sections[0]!.rows;`],
  'a list in an item a callback gets': [`const sections = [{ title: 'a', rows: [...list] }]; sections.forEach((each) => each.rows.push(first)); const rows = sections[0]!.rows;`],
  'a list in what a Map holds': [`const by = new Map([['a', { rows: [...list] }]]); by.get('a')!.rows.push(first); const rows = by.get('a')!.rows;`],
  'nodes of a tree': [`const by = new Map<string, Node>(list.map((t) => [t.id, { todo: t, kids: [] }])); by.get('a')!.kids.push({ todo: first, kids: [] }); const rows = by.get('b')!.kids.map((kid) => kid.todo);`, 'type Node = { todo: Todo; kids: Node[] };\n'],
  'a list of an object a function is given': ['const holder = { rows: [...list] }; put(holder, first); const { rows } = holder;', 'function put(holder: { rows: Todo[] }, t: Todo) { holder.rows.push(t); }\n'],
  'a list a function it is given to keeps': ['const kept = bag([...list]); kept.add(first); const { rows } = kept;', 'function bag(rows: Todo[]) { return { rows, add(t: Todo) { rows.push(t); } }; }\n'],
  'a list made in the call that fills it': ['const rows = add([...list], first);', 'function add(into: Todo[], t: Todo) { into.push(t); return into; }\n'],
  'a list a function hands out': ['const rows = [...list]; const all = () => rows; all().push(first);'],
  'a list useMemo hands on': ['const rows = [...list]; const same = useMemo(() => rows, []); same.push(first);'],
  'a list in a list': ['const rows = [...list]; const both = [rows]; both[0]!.push(first);'],
  'a list in a Map, held elsewhere too': [`const rows = [...list]; const by = new Map([['a', rows]]); by.get('a')!.push(first);`],
  'the draft of a function called with it': ['const rows = edit(list, (draft) => { draft.push(first); });', 'declare function edit<T>(from: readonly T[], change: (draft: T[]) => void): T[];\n'],
  'Array.prototype.push.call': ['const rows = [...list]; Array.prototype.push.call(rows, first);'],
  'an item set by a pattern': ['const rows = [...list]; [rows[0], rows[1]] = [first, rows[0]!];'],
  'a member set by a pattern': ['const holder = { picked: list[0]! as Todo }; [holder.picked] = [first]; const rows = [holder.picked];'],
  'a member set by an object pattern': ['const holder = { picked: list[0]! as Todo }; ({ t: holder.picked } = { t: first }); const rows = [holder.picked];'],
};
const cases = Object.entries({ ...FOLLOWED, ...REPORTED });
const fileOf = (name: string) => `case${cases.findIndex(([each]) => each === name)}.tsx`;

describe.each<BackendName>(['typescript', 'tsrs'])('data put into a list after it is made, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-filled-')));
  let checked: ReturnType<Compiler['check']>;
  let edited: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(join(root, 'src', 'jsx.d.ts'), `declare module 'react' { export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void]; export function useMemo<T>(make: () => T, deps: readonly unknown[]): T; }
declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }`);
    const helpers = join(root, 'src', 'helpers.ts');
    writeFileSync(helpers, `import type { Todo } from './graphql';\nexport function add(into: Todo[], todo: Todo) { into.push(todo); }\n`);
    for (const [name, [body, before = '']] of cases) {
      writeFileSync(join(root, 'src', fileOf(name)), `import { useMemo, useState } from 'react';
import { startQuery, type Todo } from './graphql';
${before}
export function Page() {
  const first = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
  return <ul>{rows.map((row) => <li>{row.text}</li>)}</ul>;
}
`);
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
      writeFileSync(helpers, `import type { Todo } from './graphql';\nexport function add(into: Todo[], todo: Todo) { return [...into, todo]; }\n`);
      compiler.update({ changed: [helpers] });
      edited = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(6));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const errors = (name: string, from = checked) => from.diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/${fileOf(name)}`)).map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`);

  it.each(Object.keys(FOLLOWED))('selects what is read of it on what is put in: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations.find((operation) => operation.file?.endsWith(`/${fileOf(name)}`) && /\btodo\(/.test(operation.document))!.document;
    expect(document).toMatch(/\btext\b/);
  });

  it.each(Object.keys(REPORTED))('says so where something else may read it: %s', (name) => {
    expect(errors(name)).toContainEqual(expect.stringMatching(/^TACTIQL1007 /));
  });

  it('says it of another module\'s function while that function puts into what it is given', () => {
    const name = 'a readonly list cast, handed to a function of another module';
    expect(errors(name)).toEqual([expect.stringContaining('is put into "list" here (`into.push(todo)` in `add`)')]);
    expect(errors(name, edited)).toEqual([]);
  });
});
