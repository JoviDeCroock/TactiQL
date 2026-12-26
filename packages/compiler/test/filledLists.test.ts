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
  structuredClone: ['const rows = structuredClone(list) as Todo[]; rows.push(first);'],
  'Object.assign onto a list': ['const rows = Object.assign([] as Todo[], list); rows.push(first);'],
  'a list made there, sorted': ['const rows = [...list].sort((a, b) => (a.id < b.id ? 1 : -1)); rows.push(first);'],
  'a list made there, reversed': ['const rows = [...list].reverse(); rows.unshift(first);'],
  'one of two lists made there': ['const rows = list.length ? [...list] : []; rows.push(first);'],
  'a list a function of the module makes': [
    'const rows = copy(list); rows.push(first);',
    'function copy(l: readonly Todo[]) { return [...l]; }\n',
  ],
  'a list a function called there makes': ['const rows = (() => [...list])(); rows.push(first);'],
  'a list useMemo keeps': ['const rows = useMemo(() => [...list], [list]); rows.push(first);'],
  'a list filled in useMemo': [
    'const rows = useMemo(() => { const made = list.slice(); made.push(first); return made; }, [list, first]);',
  ],
  'a list taken out of a pattern': ['const [rows] = [[...list]]; rows!.push(first);'],
  'one of the lists a function gives': [
    'const [done, open] = split(list); done.push(first); const rows = done.concat(open);',
    'function split(l: readonly Todo[]) { return [l.filter((t) => t.done), l.filter((t) => !t.done)] as const; }\n',
  ],
  'an optional push': ['const rows: Todo[] | undefined = [...list]; rows?.push(first);'],
  'a push past !': ['const rows: Todo[] | undefined = [...list]; rows!.push(first);'],
  'a function whose parameter has the name of the list': [
    'const rows = [...list]; put(rows, first);',
    'function put(rows: Todo[], t: Todo) { rows.push(t); }\n',
  ],
  'a function given more than one': [
    'const rows = [...list]; putAll(rows, first);',
    'function putAll(into: Todo[], ...ts: Todo[]) { into.push(...ts); }\n',
  ],
  'a function that puts in from a callback': [
    'const rows = [...list]; putAll(rows, [first]);',
    'function putAll(into: Todo[], ts: readonly Todo[]) { ts.forEach((t) => into.push(t)); }\n',
  ],
  'a list another name holds': ['const kept = [...list]; const rows = kept; kept.push(first);'],
  'either of two lists': [
    'const a = [...list]; const b = [...list]; (first.done ? a : b).push(first); const rows = [...a, ...b];',
  ],
  'lists in a record by name': [
    'const by: Record<string, Todo[]> = {}; (by.open ??= []).push(first); const rows = Object.values(by).flat();',
  ],
  'a list of a record by name': [
    'const by: Record<string, Todo[]> = {}; by.open = []; by.open!.push(first); const rows = by.open!;',
  ],
  'lists of Object.groupBy': [
    `const by = Object.groupBy(list, (t) => (t.done ? 'a' : 'b')) as Record<string, Todo[]>; by.a!.push(first); const rows = by.a!;`,
  ],
  'lists in a Map, taken out': [
    `const by = new Map([['a', [...list]]]); for (const each of by.values()) each.push(first); const rows = by.get('a')!;`,
  ],
  'lists in a Map, made when missing': [
    `const by = new Map<string, Todo[]>(); let at = by.get('a'); if (!at) { at = []; by.set('a', at); } at.push(first); const rows = [...by.values()].flat();`,
  ],
  'lists in an object, by a key chosen there': [
    `const by = { open: [] as Todo[], done: [] as Todo[] }; by[first.done ? 'done' : 'open'].push(first); const rows = [...by.open, ...by.done];`,
  ],
  'the lists a reduce starts from': [
    'const by = list.reduce<{ open: Todo[]; done: Todo[] }>((to, t) => { (t.done ? to.done : to.open).push(t); to.open.push(first); return to; }, { open: [], done: [] }); const rows = by.open;',
  ],
  'the lists a reduce starts from, taken apart': [
    'const { open: rows } = list.reduce<{ open: Todo[]; done: Todo[] }>((to) => { to.open.push(first); return to; }, { open: [], done: [] });',
  ],
  'a list set in a reducer of state': [
    'const [rows, setRows] = useState<Todo[]>([]); const add = () => setRows((was) => { const next = was.slice(); next.unshift(first); return next; });',
  ],
  'rows made of the data': [
    'const made = list.map((todo) => ({ todo, open: false })); made.push({ todo: first, open: true }); const rows = made.map((each) => each.todo);',
  ],
  'rows made of the data, one replaced': [
    'const made = list.map((todo) => ({ todo, open: false })); made[0] = { todo: first, open: true }; const rows = made.map((each) => each.todo);',
  ],
  'items sorted by a swap': ['const rows = [...list, first]; [rows[0], rows[1]] = [rows[1]!, rows[0]!];'],
  'a function of another module that fills it': [
    'const rows = list.slice(); add(rows, first);',
    "import { add } from './helpers';\n",
  ],
  'a const function of another module that fills it': [
    'const rows = list.slice(); addConst(rows, first);',
    "import { addConst } from './helpers';\n",
  ],
  'a function of another module that hands it to one of its own': [
    'const rows = list.slice(); addThrough(rows, first);',
    "import { addThrough } from './helpers';\n",
  ],
  'a function of another module that sets an item': [
    'const rows = list.slice(); setFirst(rows, first);',
    "import { setFirst } from './helpers';\n",
  ],
  'a function of another module that puts in each of a list': [
    'const rows = list.slice(); addEach(rows, [first]);',
    "import { addEach } from './helpers';\n",
  ],
  'a function of another module, by a namespace': [
    'const rows = list.slice(); helpers.add(rows, first);',
    "import * as helpers from './helpers';\n",
  ],
  "a method of another module's object": [
    'const rows = list.slice(); box.add(rows, first);',
    "import { box } from './helpers';\n",
  ],
  'a Set another module fills': [
    'const seen = new Set(list); see(seen, first); const rows = [...seen];',
    "import { see } from './helpers';\n",
  ],
  'a Map another module fills': [
    'const by = new Map(list.map((t) => [t.id, t] as const)); putIn(by, first); const rows = [...by.values()];',
    "import { putIn } from './helpers';\n",
  ],
  'lists in a Map another module fills': [
    "const by = new Map<string, Todo[]>([['a', [...list]]]); putInGroup(by, 'b', first); const rows = [...by.values()].flat();",
    "import { putInGroup } from './helpers';\n",
  ],
  'a list in a record another module fills': [
    'const by: Record<string, Todo[]> = { a: [...list] }; add(by.a!, first); const rows = by.a!;',
    "import { add } from './helpers';\n",
  ],
  'a list under another name, filled by another module': [
    'const rows = list.slice(); const more = rows; add(more, first);',
    "import { add } from './helpers';\n",
  ],
  'a list another module fills from a callback': [
    'const rows = list.slice(); [first].forEach((t) => add(rows, t));',
    "import { add } from './helpers';\n",
  ],
  'an item set where there is none': ['const rows: Todo[] = list.slice(0, 1); rows[1] ??= first;'],
  'an item set where it is empty': ['const rows: Todo[] = [...list]; rows[1] ||= first;'],
  "a record's item set where there is none": [
    'const by: Partial<Record<string, Todo>> = {}; for (const t of [...list, first]) by[t.id] ??= t; const rows = Object.values(by) as Todo[];',
  ],
  'a list handed to a component too': [
    'const rows = [...list]; rows.push(first); const shown = <Count rows={rows} />;',
    'function Count({ rows }: { rows: Todo[] }) { return <b>{rows.length}</b>; }\n',
  ],
  'a list given to a context in an object too': [
    'const rows = [...list]; rows.push(first); const shown = <Groups.Provider value={{ rows }}><Count /></Groups.Provider>;',
    'const Groups = createContext<{ rows: Todo[] }>({ rows: [] });\nfunction Count() { return <b>{useContext(Groups).rows.length}</b>; }\n',
  ],
  'a list of a Map, tested and handed to a component': [
    "const by = new Map<string, Todo[]>(); for (const t of [...list, first]) by.set(t.id, [t]); const group = by.get('a'); const shown = group ? <Count rows={group} /> : null; const rows = [...by.values()].flat();",
    'function Count({ rows }: { rows: Todo[] }) { return <b>{rows.length}</b>; }\n',
  ],
};
const REPORTED: Programs = {
  'a readonly list cast': ['(list as Todo[]).push(first); const rows = list;'],
  'a readonly list cast, under a name': ['const made = list as Todo[]; made.push(first); const rows = list;'],
  'a readonly list cast, handed to a function that fills it': [
    'put(list as Todo[], first); const rows = list;',
    'function put(into: Todo[], t: Todo) { into.push(t); }\n',
  ],
  'a readonly list cast, handed to a function of another module': [
    'add(list as Todo[], first); const rows = list;',
    `import { add } from './helpers';\n`,
  ],
  'a list in an object, cast': [
    'const holder = { rows: list as Todo[] }; holder.rows.push(first); const { rows } = holder;',
  ],
  'a list two objects down': [
    'const holder = { all: { rows: [...list] } }; holder.all.rows.push(first); const { rows } = holder.all;',
  ],
  'a list in an item of a list': [
    `const sections = [{ title: 'a', rows: [...list] }]; sections[0]!.rows.push(first); const rows = sections[0]!.rows;`,
  ],
  'a list in the last item of a list': [
    `const sections = [{ title: 'a', rows: [...list] }]; const last = sections[sections.length - 1]!; last.rows.push(first); const rows = sections[0]!.rows;`,
  ],
  'a list in an item a callback gets': [
    `const sections = [{ title: 'a', rows: [...list] }]; sections.forEach((each) => each.rows.push(first)); const rows = sections[0]!.rows;`,
  ],
  'a list in what a Map holds': [
    `const by = new Map([['a', { rows: [...list] }]]); by.get('a')!.rows.push(first); const rows = by.get('a')!.rows;`,
  ],
  'nodes of a tree': [
    `const by = new Map<string, Node>(list.map((t) => [t.id, { todo: t, kids: [] }])); by.get('a')!.kids.push({ todo: first, kids: [] }); const rows = by.get('b')!.kids.map((kid) => kid.todo);`,
    'type Node = { todo: Todo; kids: Node[] };\n',
  ],
  'a list of an object a function is given': [
    'const holder = { rows: [...list] }; put(holder, first); const { rows } = holder;',
    'function put(holder: { rows: Todo[] }, t: Todo) { holder.rows.push(t); }\n',
  ],
  'a list a function it is given to keeps': [
    'const kept = bag([...list]); kept.add(first); const { rows } = kept;',
    'function bag(rows: Todo[]) { return { rows, add(t: Todo) { rows.push(t); } }; }\n',
  ],
  'a list made in the call that fills it': [
    'const rows = add([...list], first);',
    'function add(into: Todo[], t: Todo) { into.push(t); return into; }\n',
  ],
  'a list a function hands out': ['const rows = [...list]; const all = () => rows; all().push(first);'],
  'a list useMemo hands on': ['const rows = [...list]; const same = useMemo(() => rows, []); same.push(first);'],
  'a list in a list': ['const rows = [...list]; const both = [rows]; both[0]!.push(first);'],
  'a list in a Map, held elsewhere too': [
    `const rows = [...list]; const by = new Map([['a', rows]]); by.get('a')!.push(first);`,
  ],
  'the draft of a function called with it': [
    'const rows = edit(list, (draft) => { draft.push(first); });',
    'declare function edit<T>(from: readonly T[], change: (draft: T[]) => void): T[];\n',
  ],
  'Array.prototype.push.call': ['const rows = [...list]; Array.prototype.push.call(rows, first);'],
  'an item set by a pattern': ['const rows = [...list]; [rows[0], rows[1]] = [first, rows[0]!];'],
  'a member set by a pattern': [
    'const holder = { picked: list[0]! as Todo }; [holder.picked] = [first]; const rows = [holder.picked];',
  ],
  'a member set by an object pattern': [
    'const holder = { picked: list[0]! as Todo }; ({ t: holder.picked } = { t: first }); const rows = [holder.picked];',
  ],
  'push bound to the list': ['const rows = [...list]; const put = rows.push.bind(rows); put(first);'],
  'add bound to a Set': [
    'const seen = new Set(list); const put = seen.add.bind(seen); put(first); const rows = [...seen];',
  ],
  'add handed on, uncalled': ['const seen = new Set(list); [first].forEach(seen.add, seen); const rows = [...seen];'],
  'push by its key': ["const rows = [...list]; rows['push'](first);"],
  'push by a key held in a const': ["const rows = [...list]; const key = 'push' as const; rows[key](first);"],
  'push taken off the prototype': ['const rows = [...list]; const { push } = Array.prototype; push.call(rows, first);'],
  'Reflect.apply': ['const rows = [...list]; Reflect.apply(Array.prototype.push, rows, [first]);'],
  'Reflect.set': ['const rows = [...list]; Reflect.set(rows, 1, first);'],
  'an item set by a loop': ['const rows = [...list]; for (rows[1] of [first]);'],
  'an item set by a pattern of a loop': ['const rows = [...list]; for ([rows[1]] of [[first]]);'],
  'a member set by a loop': [
    'const holder = { cur: list[0]! as Todo }; const rows = [...list]; for (holder.cur of [first]) rows.push(holder.cur);',
  ],
  'a function of another module, called with .call': [
    'const rows = [...list]; add.call(null, rows, first);',
    "import { add } from './helpers';\n",
  ],
  'a component that puts into its prop': [
    'const rows = [...list]; rows.push(list[0]!); const shown = <Pin rows={rows} pin={first} />;',
    'function Pin({ rows, pin }: { rows: Todo[]; pin: Todo }) { rows.push(pin); return <b />; }\n',
  ],
  'a list of a context': [
    'const rows = list; const shown = <Rows.Provider value={[...list]}><Pin pin={first} /></Rows.Provider>;',
    'const Rows = createContext<Todo[]>([]);\nfunction Pin({ pin }: { pin: Todo }) { const all = useContext(Rows); all.push(pin); return <b>{all.map((t) => t.text)}</b>; }\n',
  ],
};
/** Another module's functions; `add` puts what it is given into the list, until it is edited. */
const HELPERS = `import type { Todo } from './graphql';
export function add(into: Todo[], todo: Todo) { into.push(todo); }
export const addConst = (into: Todo[], todo: Todo) => into.push(todo);
function inner(into: Todo[], todo: Todo) { into.push(todo); }
export function addThrough(into: Todo[], todo: Todo) { inner(into, todo); }
export function setFirst(into: Todo[], todo: Todo) { into[0] = todo; }
export function addEach(into: Todo[], todos: readonly Todo[]) { for (const todo of todos) into.push(todo); }
export const box = { add(into: Todo[], todo: Todo) { into.unshift(todo); } };
export function see(seen: Set<Todo>, todo: Todo) { seen.add(todo); }
export function putIn(by: Map<string, Todo>, todo: Todo) { by.set(todo.id, todo); }
export function putInGroup(by: Map<string, Todo[]>, key: string, todo: Todo) { const at = by.get(key); if (at) at.push(todo); else by.set(key, [todo]); }
`;
/** Containers a function `fill(by, first)` of another module puts into, through a list it takes out of them. */
const CONTAINERS = {
  Map: [
    `const by = new Map<string, Todo[]>([['a', [...list]]]);`,
    'const rows = [...by.values()].flat();',
    'Map<string, Todo[]>',
  ],
  record: [
    'const by: Record<string, Todo[]> = { a: [...list] };',
    'const rows = Object.values(by).flat();',
    'Record<string, Todo[]>',
  ],
  list: ['const by = [[...list]];', 'const rows = by.flat();', 'Todo[][]'],
} as const;
const TAKEN_OUT: Record<string, readonly [container: keyof typeof CONTAINERS, body: string]> = {
  'for...of its values': ['Map', 'for (const each of by.values()) each.push(extra);'],
  'get()': ['Map', "by.get('a')?.push(extra);"],
  'get(), in a const': ['Map', "const each = by.get('a'); if (each) each.push(extra);"],
  'for...of its entries': ['Map', 'for (const [, each] of by) each.push(extra);'],
  forEach: ['Map', 'by.forEach((each) => each.push(extra));'],
  'an entry under another name': [
    'Map',
    'for (const [, each] of by.entries()) { const more = each; more.unshift(extra); }',
  ],
  'a function of its own': [
    'Map',
    'for (const each of by.values()) inner(each, extra); function inner(into: Todo[], one: Todo) { into.push(one); }',
  ],
  'Object.values': ['record', 'Object.values(by).forEach((each) => each.push(extra));'],
  'for...in': ['record', 'for (const key in by) by[key]!.push(extra);'],
  'a let set to it': ['record', 'for (const key of Object.keys(by)) { let each; each = by[key]!; each.push(extra); }'],
  filter: ['list', 'by.filter((each) => each.length).forEach((each) => each.push(extra));'],
  'a list made of it': ['list', '[by[0]!].map((each) => each.push(extra));'],
  'a loop in a loop': ['list', 'for (const each of by) for (const one of [extra]) each.push(one);'],
};
/** The same, in ways the compiler does not follow: said. */
const TAKEN_OUT_UNSEEN: typeof TAKEN_OUT = {
  'an item set': ['Map', '[...by.values()].forEach((each) => { each[0] = extra; });'],
  'a pattern': ['Map', 'const [each] = by.values(); each!.push(extra);'],
  'Array.from its values': ['Map', 'Array.from(by.values(), (each) => each.push(extra));'],
  'a pattern of names': ['record', 'const { a } = by; a!.push(extra);'],
  'at()': ['list', 'by.at(-1)!.push(extra);'],
  'find()': ['list', 'by.find((each) => each.length)!.push(extra);'],
  'an object it is put in': ['list', 'const held = { each: by[0]! }; held.each.push(extra);'],
};
const takenOut = Object.entries({ ...TAKEN_OUT, ...TAKEN_OUT_UNSEEN });
const fillerOf = (name: string) => `fill${takenOut.findIndex(([each]) => each === name)}`;
const DETAIL = 'function Detail({ todo }: { todo: Todo }) { return <p>{todo.text}</p>; }\n';
/** Right code around lists a component fills itself, and copies it keeps in state: it was refused. */
const CLEAN: Record<string, string> = {
  'an item of a Map handed to a child': `${DETAIL}export function Page({ id }: { id: string }) { const todos = startQuery().todos(); const byId = new Map<string, Todo>(); for (const todo of todos) byId.set(todo.id, todo); const selected = byId.get(id); return <div>{selected ? <Detail todo={selected} /> : null}</div>; }`,
  'an item of a record handed to a child': `${DETAIL}export function Page({ id }: { id: string }) { const todos = startQuery().todos(); const byId: Record<string, Todo> = {}; for (const todo of todos) byId[todo.id] = todo; const selected = byId[id]; return <div>{selected && <Detail todo={selected} />}</div>; }`,
  'an item of a list handed to a child': `${DETAIL}export function Page({ at }: { at: number }) { const todos = startQuery().todos(); const open: Todo[] = []; for (const todo of todos) if (!todo.done) open.push(todo); const current = open[at % open.length]; return <div>{current && <Detail todo={current} />}</div>; }`,
  'an item of a list handed to a function':
    'function line(todo: Todo) { return todo.text; }\nexport function Page() { const todos = startQuery().todos(); const open: Todo[] = []; for (const todo of todos) open.push(todo); const last = open[open.length - 1]!; return <p>{line(last)}</p>; }',
  'a list of a Map handed to a child': `function Details({ rows }: { rows: Todo[] }) { return <p>{rows[0]!.text}</p>; }\nexport function Page({ id }: { id: string }) { const todos = startQuery().todos(); const by = new Map<string, Todo[]>(); for (const todo of todos) { const each = by.get(todo.id); if (each) each.push(todo); else by.set(todo.id, [todo]); } const selected = by.get(id); return <div>{selected ? <Details rows={selected} /> : null}</div>; }`,
  'the first of each, by ??=':
    'export function Page() { const todos = startQuery().todos(); const first: Partial<Record<string, Todo>> = {}; for (const todo of todos) first[todo.id] ??= todo; return <ul>{Object.values(first).map((todo) => <li>{todo!.text}</li>)}</ul>; }',
  'the first of each, by ||=':
    'export function Page({ id }: { id: string }) { const todos = startQuery().todos(); const first: Partial<Record<string, Todo>> = {}; for (const todo of todos) first[todo.id] ||= todo; return <ul>{first[id]?.text}</ul>; }',
  'a copy in state, read by a field with arguments': `function Editor({ todo }: { todo: Todo }) { const [draft, setDraft] = useState(() => ({ ...todo, dirty: false })); return <form onClick={() => setDraft({ ...draft, dirty: true })}>{draft.text}{draft.comments({ first: 3 }).map((comment) => <li>{comment.body}</li>)}</form>; }\nexport function Page() { const todo = startQuery().todo({ id: 'x' }); return todo ? <Editor todo={todo} /> : null; }`,
  'a copy in state, filtered by a type predicate': `function Editor({ todo }: { todo: Todo }) { const [draft, setDraft] = useState(() => ({ ...todo, dirty: false })); return <form onClick={() => setDraft({ ...draft, dirty: true })}>{draft.text}{draft.tags.filter((tag): tag is 'a' => tag === 'a').join()}</form>; }\nexport function Page() { const todo = startQuery().todo({ id: 'x' }); return todo ? <Editor todo={todo} /> : null; }`,
};
const cases = Object.entries({
  ...FOLLOWED,
  ...REPORTED,
  ...Object.fromEntries(
    takenOut.map(([name, [container]]) => [
      name,
      [
        `${CONTAINERS[container][0]} fill(by, first); ${CONTAINERS[container][1]}`,
        `import { fill } from './${fillerOf(name)}';\n`,
      ] as const,
    ]),
  ),
});
const fileOf = (name: string) => `case${cases.findIndex(([each]) => each === name)}.tsx`;

describe.each<BackendName>(['typescript', 'tsrs'])('data put into a list after it is made, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-filled-')));
  let checked: ReturnType<Compiler['check']>;
  let edited: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(
      join(root, 'src', 'jsx.d.ts'),
      `declare module 'react' { export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void]; export function useMemo<T>(make: () => T, deps: readonly unknown[]): T;
  export interface Context<T> { Provider(props: { value: T; children?: unknown }): JSX.Element }
  export function createContext<T>(first: T): Context<T>; export function useContext<T>(context: Context<T>): T; }
declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }`,
    );
    const helpers = join(root, 'src', 'helpers.ts');
    writeFileSync(helpers, HELPERS);
    for (const [name, [body, before = '']] of cases) {
      writeFileSync(
        join(root, 'src', fileOf(name)),
        `import { createContext, useContext, useMemo, useState } from 'react';
import { startQuery, type Todo } from './graphql';
${before}
export function Page() {
  const first = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
  return <ul>{rows.map((row) => <li>{row.text}</li>)}</ul>;
}
`,
      );
    }
    for (const [name, [container, body]] of takenOut) {
      writeFileSync(
        join(root, 'src', `${fillerOf(name)}.ts`),
        `import type { Todo } from './graphql';\nexport function fill(by: ${CONTAINERS[container][2]}, extra: Todo) { ${body} }\n`,
      );
    }
    Object.values(CLEAN).forEach((source, index) =>
      writeFileSync(
        join(root, 'src', `clean${index}.tsx`),
        `import { useState } from 'react';\nimport { startQuery, type Todo } from './graphql';\n${source}\n`,
      ),
    );
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
      writeFileSync(
        helpers,
        HELPERS.replace(
          'add(into: Todo[], todo: Todo) { into.push(todo); }',
          'add(into: Todo[], todo: Todo) { return [...into, todo]; }',
        ),
      );
      compiler.update({ changed: [helpers] });
      edited = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(6));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const errors = (name: string, from = checked) =>
    from.diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith(`/${fileOf(name)}`))
      .map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`);

  it.each(Object.keys(FOLLOWED))('selects what is read of it on what is put in: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations.find(
      (operation) => operation.file?.endsWith(`/${fileOf(name)}`) && /\btodo\(/.test(operation.document),
    )!.document;
    expect(document).toMatch(/\btext\b/);
  });

  it.each(Object.keys(REPORTED))('says so where something else may read it: %s', (name) => {
    expect(errors(name)).toContainEqual(expect.stringMatching(/^TACTIQL1007 /));
  });

  it.each(Object.keys(TAKEN_OUT))(
    'selects what is read on what another module puts into a list it takes out by %s',
    (name) => {
      expect(errors(name)).toEqual([]);
      expect(
        checked.operations.find(
          (operation) => operation.file?.endsWith(`/${fileOf(name)}`) && /\btodo\(/.test(operation.document),
        )!.document,
      ).toMatch(/\btext\b/);
    },
  );

  it.each(Object.keys(TAKEN_OUT_UNSEEN))('says so where another module puts into a list it takes out by %s', (name) => {
    expect(
      checked.diagnostics
        .filter((diagnostic) => diagnostic.file.endsWith(`/${fillerOf(name)}.ts`))
        .map((diagnostic) => diagnostic.code),
    ).toEqual(['TACTIQL1007']);
  });

  it.each(Object.keys(CLEAN).map((name, index) => [name, index] as const))('says nothing of %s', (_name, index) => {
    expect(
      checked.diagnostics
        .filter((diagnostic) => diagnostic.file.endsWith(`/clean${index}.tsx`))
        .map((diagnostic) => diagnostic.message),
    ).toEqual([]);
    expect(
      checked.operations
        .filter((operation) => operation.file?.endsWith(`/clean${index}.tsx`))
        .map((operation) => operation.document)
        .join(' '),
    ).toMatch(/\btext\b/);
  });

  it("says it of another module's function while that function puts into what it is given", () => {
    const name = 'a readonly list cast, handed to a function of another module';
    expect(errors(name)).toEqual([expect.stringContaining('is put into "list" here (`into.push(todo)` in `add`)')]);
    expect(errors(name, edited)).toEqual([]);
  });
});
