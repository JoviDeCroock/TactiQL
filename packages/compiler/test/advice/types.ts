/** Programs refused: data typed as no schema type covers (TACTIQL1001 to 1003, 1008). */
import type { Case } from './case.ts';

export const types: Record<string, Case> = {
  // A mutation's result handed to a function that throws for each error type and returns the object (a Vendure storefront).
  K1008m: {
    reported: [
      'TACTIQL1001[pass-as-parameter]',
      'TACTIQL1001[return-what-it-is-given]',
      'TACTIQL1007[type-each-type]',
      'TACTIQL1008[narrow-by-type]',
    ],
    says: 'No GraphQL type covers Todo | Problem, so "result" cannot become a fragment. A value of ArchiveResult is one or the other',
    reads: ['Locked.message', 'Missing.message', 'Todo.text'],
    before: `import { startMutation, type Problem, type Todo } from './graphql';

function $unwrap(result: Todo | Problem): Todo {
  if (result.__typename !== 'Todo') throw new Error(result.message);
  return result;
}
export async function $archive(id: string) {
  const mutation = startMutation();
  return $unwrap(await mutation.archive({ id })).text;
}
`,
    after: `import { startMutation, type Problem } from './graphql';

function $isProblem(result: { __typename: string }): result is Problem {
  return result.__typename !== 'Todo';
}
export async function $archive(id: string) {
  const mutation = startMutation();
  const result = await mutation.archive({ id });
  if ($isProblem(result)) throw new Error(result.message);
  return result.text;
}
`,
  },
  // A zustand store keeps the picked todo; another component reads it.
  K1001a: {
    reported: ['TACTIQL1001[store-ids-or-rows]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
    before: `import { create } from 'zustand';
import { startQuery, type Todo } from './graphql';

const use$Selection = create<{ todo: Todo | null; select: (todo: Todo) => void }>((set) => ({ todo: null, select: (todo) => set({ todo }) }));

export function $List() {
  const todos = startQuery().todos({ limit: 20 });
  const select = use$Selection((state) => state.select);
  return <ul>{todos.map((todo) => <li key={todo.id} onClick={() => select(todo)}>{todo.text}</li>)}</ul>;
}

export function $Details() {
  const todo = use$Selection((state) => state.todo);
  return todo && <aside>{todo.text} by {todo.author.name}</aside>;
}
`,
    after: `import { create } from 'zustand';
import { startQuery } from './graphql';

type Picked = { text: string; authorName: string };
const use$Selection = create<{ todo: Picked | null; select: (todo: Picked) => void }>((set) => ({ todo: null, select: (todo) => set({ todo }) }));

export function $List() {
  const todos = startQuery().todos({ limit: 20 });
  const select = use$Selection((state) => state.select);
  return <ul>{todos.map((todo) => <li key={todo.id} onClick={() => select({ text: todo.text, authorName: todo.author.name })}>{todo.text}</li>)}</ul>;
}

export function $Details() {
  const todo = use$Selection((state) => state.todo);
  return todo && <aside>{todo.text} by {todo.authorName}</aside>;
}
`,
  },
  // An optimistic list: the ids go where useOptimistic takes the value, and the update keeps ids.
  K1001o: {
    reported: ['TACTIQL1001[keep-the-order]'],
    says: 'useOptimistic(todos.map((todo) => todo.id), <update of ids>)',
    applied: { '<update of ids>': '(list: readonly string[], id: string) => [...list, id]' },
    reads: ['Todo.author', 'Todo.id', 'User.name'],
    before: `import { useOptimistic } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Shown() {
  const todos = startQuery().todos({ limit: 20 });
  const [shown, add] = useOptimistic(todos, (list: readonly Todo[], todo: Todo) => [...list, todo]);
  return <ul>{shown.map((todo) => <li key={todo.id} onClick={() => add(todo)}>{todo.author.name}</li>)}</ul>;
}
`,
    after: `import { useOptimistic } from 'react';
import { startQuery } from './graphql';

export function $Shown() {
  const todos = startQuery().todos({ limit: 20 });
  const [shown, add] = useOptimistic(todos.map((todo) => todo.id), (list: readonly string[], id: string) => [...list, id]);
  return <ul>{shown.map((id) => todos.find((todo) => todo.id === id)).map((todo) => todo && <li key={todo.id} onClick={() => add(todo.id)}>{todo.author.name}</li>)}</ul>;
}
`,
  },
  // What an action gives back: its dispatch is called with the form's data, so the id is what the action returns.
  K1001aa: {
    reported: ['TACTIQL1001[keep-the-id]'],
    says: 'useActionState(<action of ids>, todos[0]!.id)',
    omits: 'next(todo.id)',
    applied: {
      '<action of ids>':
        'async (previous: string, _form: FormData) => todos[(todos.findIndex((todo) => todo.id === previous) + 1) % todos.length]!.id',
    },
    reads: ['Todo.author', 'Todo.id', 'User.name'],
    before: `import { useActionState } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Rotate() {
  const todos = startQuery().todos({ limit: 20 });
  const [current, next] = useActionState(async (previous: Todo, _form: FormData) => todos[(todos.indexOf(previous) + 1) % todos.length]!, todos[0]!);
  return <form action={next}><button type="submit">Next</button>{current.author.name}</form>;
}
`,
    after: `import { useActionState } from 'react';
import { startQuery } from './graphql';

export function $Rotate() {
  const todos = startQuery().todos({ limit: 20 });
  const [currentId, next] = useActionState(async (previous: string, _form: FormData) => todos[(todos.findIndex((todo) => todo.id === previous) + 1) % todos.length]!.id, todos[0]!.id);
  return <form action={next}><button type="submit">Next</button>{todos.find((todo) => todo.id === currentId)?.author.name}</form>;
}
`,
  },
  // State a hook of the app keeps and hands out a function to set: what that function is given is not followed.
  K1001dr: {
    reported: ['TACTIQL1001[keep-the-id]'],
    says: 'keep plain values, one for each field that is edited',
    omits: 'does not get through its parameters',
    reads: ['Todo.text'],
    before: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

function use$Draft(todo: Todo) {
  const [draft, setDraft] = useState(todo);
  return [draft, (patch: Partial<Todo>) => setDraft((was) => ({ ...was, ...patch }))] as const;
}
export function $Edit() {
  const todo = startQuery().todo({ id: '1' })!;
  const [draft, edit] = use$Draft(todo);
  return <button onClick={() => edit({ text: 'x' })}>{draft.text}</button>;
}
`,
    after: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

function use$Draft(todo: Todo) {
  const [draft, setDraft] = useState({ text: todo.text });
  return [draft, (patch: { text?: string }) => setDraft((was) => ({ ...was, ...patch }))] as const;
}
export function $Edit() {
  const todo = startQuery().todo({ id: '1' })!;
  const [draft, edit] = use$Draft(todo);
  return <button onClick={() => edit({ text: 'x' })}>{draft.text}</button>;
}
`,
  },
  // What lodash's get gives back from a path, read further: the whole path goes in the call.
  K1001w: {
    reported: ['TACTIQL1001[whole-path-in-call]'],
    says: "get(todo, 'author.name')",
    reads: ['Todo.author', 'User.name'],
    before: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $Byline() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{get(todo, 'author').name}</p>;
}
`,
    after: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $Byline() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{get(todo, 'author.name')}</p>;
}
`,
  },
  // Functions in pairs of a list, taken by their place: the items written as objects, the function called by its name.
  K1001k: {
    reported: ['TACTIQL1001[items-as-objects]', 'TACTIQL1001[items-as-objects]'],
    says: "Write each item as an object, [{ name: 'Text', cell: (t: Todo) => t.text }, ...], and call it by that name (`item.cell(t)`)",
    applied: {
      'Write each item as an object, [': '[',
      ', ...], and call it by that name (`item.cell(t)`)': ", { name: 'Author', cell: (t: Todo) => t.author.name }]",
    },
    reads: ['Todo.author', 'Todo.text', 'User.name'],
    before: `import { startQuery, type Todo } from './graphql';

const columns = [['Text', (t: Todo) => t.text], ['Author', (t: Todo) => t.author.name]] as const;

export function $Csv() {
  const todos = startQuery().todos({ limit: 10 });
  return <pre>{todos.map((t) => columns.map(([, cell]) => cell(t)).join(',')).join('\\n')}</pre>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

const columns = [{ name: 'Text', cell: (t: Todo) => t.text }, { name: 'Author', cell: (t: Todo) => t.author.name }];

export function $Csv() {
  const todos = startQuery().todos({ limit: 10 });
  return <pre>{todos.map((t) => columns.map((item) => item.cell(t)).join(',')).join('\\n')}</pre>;
}
`,
  },
  // A render prop's default: declared as a function of the module and called by its name where no function is passed.
  K1001l: {
    reported: ['TACTIQL1001[call-it-by-name]'],
    says: '`function childrenDefault(t: Todo) { ... }`, `children ? children(r) : childrenDefault(r)`',
    applied: {
      '`function childrenDefault(t: Todo) { ... }`, `children ? children(r) : childrenDefault(r)`':
        'children ? children(r) : childrenDefault(r)',
    },
    reads: ['Todo.author', 'User.name'],
    before: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

function $Rows({ rows, children = (t) => t.author.name }: { rows: readonly Todo[]; children?: (t: Todo) => ReactNode }) {
  return <ul>{rows.map((r) => <li key={r.id}>{children(r)}</li>)}</ul>;
}

export function $List() {
  return <$Rows rows={startQuery().todos({ limit: 10 })} />;
}
`,
    after: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

function childrenDefault(t: Todo) {
  return t.author.name;
}

function $Rows({ rows, children }: { rows: readonly Todo[]; children?: (t: Todo) => ReactNode }) {
  return <ul>{rows.map((r) => <li key={r.id}>{children ? children(r) : childrenDefault(r)}</li>)}</ul>;
}

export function $List() {
  return <$Rows rows={startQuery().todos({ limit: 10 })} />;
}
`,
  },
  // Functions in a list written as a prop that the component calls with each row: the list declared in a const.
  K1001m: {
    reported: ['TACTIQL1001[list-in-a-const]', 'TACTIQL1001[list-in-a-const]'],
    says: '`const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]`, <$Table cols={cols} />',
    applied: {
      '`const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]`, <$Table cols={cols} />':
        'const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]',
    },
    reads: ['Todo.author', 'Todo.text', 'User.name'],
    before: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

function $Table({ rows, cols }: { rows: readonly Todo[]; cols: readonly ((t: Todo) => ReactNode)[] }) {
  return <ul>{rows.map((r) => <li key={r.id}>{cols.map((c, i) => <span key={i}>{c(r)}</span>)}</li>)}</ul>;
}

export function $Page() {
  return <$Table rows={startQuery().todos({ limit: 10 })} cols={[(t) => t.text, (t) => t.author.name]} />;
}
`,
    after: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

function $Table({ rows, cols }: { rows: readonly Todo[]; cols: readonly ((t: Todo) => ReactNode)[] }) {
  return <ul>{rows.map((r) => <li key={r.id}>{cols.map((c, i) => <span key={i}>{c(r)}</span>)}</li>)}</ul>;
}

const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name];

export function $Page() {
  return <$Table rows={startQuery().todos({ limit: 10 })} cols={cols} />;
}
`,
  },
  // A "safe context" made inside a function: the context made at the module's top level, read with useContext.
  K1001s: {
    reported: ['TACTIQL1001[context-at-module-level]', 'TACTIQL1055[context-at-module-level]'],
    says: '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)',
    applied: {
      '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)':
        'const RowContext = createContext<Todo | null>(null)',
    },
    reads: ['Todo.author', 'User.name'],
    before: `import { createContext, useContext } from 'react';
import { startQuery, type Todo } from './graphql';

function createSafeContext<V>() {
  const Context = createContext<V | null>(null);
  const use = () => {
    const value = useContext(Context);
    if (value === null) throw new Error('no provider');
    return value;
  };
  return [Context.Provider, use] as const;
}

const [RowProvider, useRow] = createSafeContext<Todo>();

function $Owner() {
  return <p>{useRow().author.name}</p>;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <RowProvider value={todo}><$Owner /></RowProvider>;
}
`,
    after: `import { createContext, useContext } from 'react';
import { startQuery, type Todo } from './graphql';

const RowContext = createContext<Todo | null>(null);

function $Owner() {
  return <p>{useContext(RowContext)?.author.name}</p>;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <RowContext.Provider value={todo}><$Owner /></RowContext.Provider>;
}
`,
  },
  // A child picker is handed the state's setter.
  K1001c: {
    reported: ['TACTIQL1001[keep-the-id]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
    before: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

function $Picker({ todos, onPick }: { todos: readonly Todo[]; onPick: (todo: Todo) => void }) {
  return <ul>{todos.map((todo) => <li key={todo.id} onClick={() => onPick(todo)}>{todo.text}</li>)}</ul>;
}

export function $Screen() {
  const todos = startQuery().todos({ limit: 20 });
  const [open, setOpen] = useState<Todo | null>(null);
  return (
    <main>
      <$Picker todos={todos} onPick={setOpen} />
      {open && <p>{open.author.name}: {open.text}</p>}
    </main>
  );
}
`,
    after: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

function $Picker({ todos, onPick }: { todos: readonly Todo[]; onPick: (todo: Todo) => void }) {
  return <ul>{todos.map((todo) => <li key={todo.id} onClick={() => onPick(todo)}>{todo.text}</li>)}</ul>;
}

export function $Screen() {
  const todos = startQuery().todos({ limit: 20 });
  const [openId, setOpen] = useState<string | null>(null);
  const open = todos.find((todo) => todo.id === openId);
  return (
    <main>
      <$Picker todos={todos} onPick={(todo) => setOpen(todo.id)} />
      {open && <p>{open.author.name}: {open.text}</p>}
    </main>
  );
}
`,
  },
  // A filter prop with more members than the arguments.
  K1003a: {
    reported: ['TACTIQL1003[write-out]'],
    reads: ['Todo.text'],
    before: `import { startQuery, type Status } from './graphql';

export function $List({ filter }: { filter: { status: Status; limit: number; search: string } }) {
  const todos = startQuery().todos(filter);
  return <ul>{todos.filter((todo) => todo.text.includes(filter.search)).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { startQuery, type Status } from './graphql';

export function $List({ filter }: { filter: { status: Status; limit: number; search: string } }) {
  const todos = startQuery().todos({ status: filter.status, limit: filter.limit });
  return <ul>{todos.filter((todo) => todo.text.includes(filter.search)).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
  },
  // Defaults spread under optional options: the fix keeps each default.
  K1003c: {
    reported: ['TACTIQL1003[write-out]'],
    says: 'limit: options.limit ?? defaults.limit, status: options.status ?? defaults.status',
    reads: ['Todo.text'],
    before: `import { startQuery, type Status } from './graphql';

const defaults = { limit: 20, status: 'OPEN' as Status };

export function $List({ options }: { options: Partial<typeof defaults> & { title: string } }) {
  const todos = startQuery().todos({ ...defaults, ...options });
  return <section><h2>{options.title}</h2>{todos.map((todo) => <p key={todo.id}>{todo.text}</p>)}</section>;
}
`,
    after: `import { startQuery, type Status } from './graphql';

const defaults = { limit: 20, status: 'OPEN' as Status };

export function $List({ options }: { options: Partial<typeof defaults> & { title: string } }) {
  const todos = startQuery().todos({ ...defaults, limit: options.limit ?? defaults.limit, status: options.status ?? defaults.status });
  return <section><h2>{options.title}</h2>{todos.map((todo) => <p key={todo.id}>{todo.text}</p>)}</section>;
}
`,
  },
  // Data already a parameter, handed over by code the compiler does not follow: each message names that code and the
  // A list handed to a function declared out of sight that returns schema data of its own type: the plain values to
  // hand it are made from that list, with <field> for what it reads.
  K1001j: {
    reported: ['TACTIQL1001[use-followed-code]', 'TACTIQL1007[type-with-fields]'],
    says: '(rows.map((row) => ({ id: row.id, <field>: row.<field> })), with each field "rankRows" reads in place of <field>)',
    reads: ['Todo.status', 'Todo.text'],
    before: `import { startQuery, type Todo } from './graphql';

declare function rankRows(rows: readonly Todo[]): Todo[];

export function $Ranked() {
  const rows = startQuery().todos({ limit: 10 });
  return <ul>{rankRows(rows).map((row) => <li key={row.id}>{row.text} {row.status}</li>)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Ranked() {
  const rows = startQuery().todos({ limit: 10 });
  return <ul>{rows.toSorted((a, b) => a.text.localeCompare(b.text)).map((row) => <li key={row.id}>{row.text} {row.status}</li>)}</ul>;
}
`,
  },
  // rewrite it follows, not "receive the data as a parameter". A generator's yield:
  K1001e: {
    reported: ['TACTIQL1001[use-followed-code]'],
    says: 'Have it return a list made with array methods instead (`return rows.map((row) => ...)`)',
    reads: ['Todo.author', 'User.name'],
    before: `import { startQuery, type Todo } from './graphql';

function* authorsOf(rows: readonly Todo[]) {
  for (const row of rows) yield row.author;
}

export function $Authors() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{[...authorsOf(todos)].map((author) => <li key={author.id}>{author.name}</li>)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function authorsOf(rows: readonly Todo[]) {
  return rows.map((row) => row.author);
}

export function $Authors() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{authorsOf(todos).map((author) => <li key={author.id}>{author.name}</li>)}</ul>;
}
`,
  },
  // `for await` over an async generator.
  K1001f: {
    reported: ['TACTIQL1001[use-followed-code]'],
    says: 'Loop over the list of data itself (`for (const row of todos)`)',
    reads: ['Todo.author', 'User.name'],
    before: `import { useEffect, useState } from 'react';
import { startQuery, type Todo } from './graphql';

async function* stream(rows: readonly Todo[]) {
  for (const row of rows) yield row;
}

export function $Last() {
  const todos = startQuery().todos({ limit: 10 });
  const [last, setLast] = useState('');
  useEffect(() => {
    void (async () => {
      for await (const row of stream(todos)) setLast(row.author.name);
    })();
  }, [todos]);
  return <p>{last}</p>;
}
`,
    after: `import { useEffect, useState } from 'react';
import { startQuery } from './graphql';

export function $Last() {
  const todos = startQuery().todos({ limit: 10 });
  const [last, setLast] = useState('');
  useEffect(() => {
    for (const row of todos) setLast(row.author.name);
  }, [todos]);
  return <p>{last}</p>;
}
`,
  },
  // An array method run through .call().
  K1001g: {
    reported: ['TACTIQL1001[use-followed-code]'],
    says: 'Call the method on the data itself (`todos.map(...)`)',
    reads: ['Todo.text'],
    before: `import { startQuery, type Todo } from './graphql';

export function $Texts() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{Array.prototype.map.call(todos, (todo: Todo) => todo.text).join(', ')}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

export function $Texts() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{todos.map((todo: Todo) => todo.text).join(', ')}</p>;
}
`,
  },
  // A function called where it is written.
  K1001h: {
    reported: ['TACTIQL1001[call-it-by-name]', 'TACTIQL1007[type-with-fields]'],
    says: '`format(todo)`',
    reads: ['Todo.text'],
    before: `import { startQuery, type Todo } from './graphql';

export function $Title() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <h1>{((row: Todo) => row.text.toUpperCase())(todo)}</h1>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function format(row: Todo) {
  return row.text.toUpperCase();
}

export function $Title() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <h1>{format(todo)}</h1>;
}
`,
  },
  // An event's detail, however the listener types the event.
  K1001i: {
    reported: ['TACTIQL1001[use-followed-code]'],
    says: 'Put a plain object of the fields it reads in detail where the event is made (`new CustomEvent(type, { detail: { ... } })`)',
    reads: ['Todo.text'],
    before: `import { useEffect, useState } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Echo() {
  const todo = startQuery().todo({ id: '1' });
  const [text, setText] = useState('');
  useEffect(() => {
    const on = (event: Event) => setText((event as CustomEvent<Todo>).detail.text);
    window.addEventListener('todo', on);
    if (todo) window.dispatchEvent(new CustomEvent('todo', { detail: todo }));
    return () => window.removeEventListener('todo', on);
  }, [todo]);
  return <p>{text}</p>;
}
`,
    after: `import { useEffect, useState } from 'react';
import { startQuery } from './graphql';

export function $Echo() {
  const todo = startQuery().todo({ id: '1' });
  const [text, setText] = useState('');
  useEffect(() => {
    const on = (event: Event) => setText((event as CustomEvent<{ text: string }>).detail.text);
    window.addEventListener('todo', on);
    if (todo) window.dispatchEvent(new CustomEvent('todo', { detail: { text: todo.text } }));
    return () => window.removeEventListener('todo', on);
  }, [todo]);
  return <p>{text}</p>;
}
`,
  },
  // A key that names a field with arguments or another: the field is read by name with its arguments, the other by the key.
  K1002a: {
    reported: ['TACTIQL1002[read-by-name]'],
    says: 'viewer.avatar({ size: <Int!> })',
    applied: { '<Int!>': '32' },
    reads: ['User.avatar', 'User.name'],
    before: `import { startQuery } from './graphql';

export function $Cell({ field }: { field: 'name' | 'avatar' }) {
  const viewer = startQuery().viewer;
  return <td>{String(viewer[field])}</td>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Cell({ field }: { field: 'name' | 'avatar' }) {
  const viewer = startQuery().viewer;
  return <td>{field === 'avatar' ? viewer.avatar({ size: 32 }) : String(viewer[field as 'name'])}</td>;
}
`,
  },
  // A list cast through any: its copy is a list ({ ...todos } type-checks and has no map() at run time).
  K1001dl: {
    reported: ['TACTIQL1001[drop-the-cast]'],
    says: 'Use "todos" itself (or a copy, [...todos])',
    omits: '{ ...todos }',
    reads: ['Todo.text'],
    before: `import { startQuery } from './graphql';

export function $Rows() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = todos as any as { text: string }[];
  return <ul>{rows.map((row, i) => <li key={i}>{row.text}</li>)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Rows() {
  const todos = startQuery().todos({ limit: 2 });
  const rows = [...todos];
  return <ul>{rows.map((row, i) => <li key={i}>{row.text}</li>)}</ul>;
}
`,
  },
  // A ref that collects rows with push(): typed as a list that cannot change and assigned whole, it is followed.
  K1001r: {
    reported: ['TACTIQL1001[readonly-ref]'],
    says: 'Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly Todo[]>([]), with seen.current = [...seen.current, todo]',
    reads: ['Todo.author', 'User.name'],
    before: `import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Seen() {
  const todo = startQuery().todo({ id: '1' })!;
  const seen = useRef<Todo[]>([]);
  seen.current.push(todo);
  return <p>{seen.current.map((t) => t.author.name).join()}</p>;
}
`,
    after: `import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Seen() {
  const todo = startQuery().todo({ id: '1' })!;
  const seen = useRef<readonly Todo[]>([]);
  seen.current = [...seen.current, todo];
  return <p>{seen.current.map((t) => t.author.name).join()}</p>;
}
`,
  },
  // The assignment of the first message without the type (what it said before): the type is the cause it names.
  K1001rs: {
    reported: ['TACTIQL1001[readonly-ref]'],
    says: '"seen.current" is typed Todo[], a value that can be changed in place, and what it held is handed on',
    reads: ['Todo.author', 'User.name'],
    before: `import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Seen() {
  const todo = startQuery().todo({ id: '1' })!;
  const seen = useRef<Todo[]>([]);
  seen.current = [...seen.current, todo];
  return <p>{seen.current.map((t) => t.author.name).join()}</p>;
}
`,
    after: `import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Seen() {
  const todo = startQuery().todo({ id: '1' })!;
  const seen = useRef<readonly Todo[]>([]);
  seen.current = [...seen.current, todo];
  return <p>{seen.current.map((t) => t.author.name).join()}</p>;
}
`,
  },
  // A class component that maps a list of its props: the class is named, with the function component to write.
  K1001cm: {
    reported: ['TACTIQL1001[function-component]'],
    says: 'function $Table({ rows }: { rows: readonly Todo[] }) { ... }',
    reads: ['Todo.author', 'User.name'],
    before: `import { Component } from 'react';
import { startQuery, type Todo } from './graphql';

class $Table extends Component<{ rows: readonly Todo[] }> {
  render() {
    return <ul>{this.props.rows.map((row) => <li key={row.id}>{row.author.name}</li>)}</ul>;
  }
}

export function $Page() {
  return <$Table rows={startQuery().todos({ limit: 2 })} />;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Table({ rows }: { rows: readonly Todo[] }) {
  return <ul>{rows.map((row) => <li key={row.id}>{row.author.name}</li>)}</ul>;
}

export function $Page() {
  return <$Table rows={startQuery().todos({ limit: 2 })} />;
}
`,
  },
  // Iterated with for...of into a list of the class: the class again, not how the list is filled.
  K1001cf: {
    reported: ['TACTIQL1001[function-component]'],
    says: 'is a class component',
    omits: 'is filled in a step',
    reads: ['Todo.text'],
    before: `import { Component } from 'react';
import { startQuery, type Todo } from './graphql';

class $List extends Component<{ rows: readonly Todo[] }> {
  render() {
    const list: Todo[] = [];
    for (const row of this.props.rows) list.push(row);
    return <p>{list.map((todo) => todo.text).join()}</p>;
  }
}

export function $Page() {
  return <$List rows={startQuery().todos({ limit: 2 })} />;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $List({ rows }: { rows: readonly Todo[] }) {
  const list: Todo[] = [];
  for (const row of rows) list.push(row);
  return <p>{list.map((todo) => todo.text).join()}</p>;
}

export function $Page() {
  return <$List rows={startQuery().todos({ limit: 2 })} />;
}
`,
  },
  // A function kept in state and called with the data: the state is the cause, a const the fix.
  K1001fs: {
    reported: ['TACTIQL1001[call-it-by-name]'],
    says: 'Keep it in a const, `const fmt = (t: Todo) => t.text`',
    omits: 'Schema data has to be read from',
    reads: ['Todo.text'],
    before: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Text() {
  const todo = startQuery().todo({ id: '1' })!;
  const [fmt] = useState<(t: Todo) => string>(() => (t: Todo) => t.text);
  return <p>{fmt(todo)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

export function $Text() {
  const todo = startQuery().todo({ id: '1' })!;
  const fmt = (t: Todo) => t.text;
  return <p>{fmt(todo)}</p>;
}
`,
  },
  // A list of a module-level object filled by its method: ids kept there, looked up where read.
  K1001ms: {
    reported: ['TACTIQL1001[keep-the-id]'],
    says: '"store.opened" belongs to "store", declared at module level',
    reads: ['Todo.author', 'User.name'],
    before: `import { startQuery, type Todo } from './graphql';

const store = { opened: [] as Todo[], open(t: Todo) { this.opened.push(t); } };

export function $Opened() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((t) => <li key={t.id} onClick={() => store.open(t)}>{t.text}</li>)}{store.opened.map((t) => <li key={t.id}>{t.author.name}</li>)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

const store = { opened: [] as string[], open(id: string) { this.opened.push(id); } };

export function $Opened() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((t) => <li key={t.id} onClick={() => store.open(t.id)}>{t.text}</li>)}{store.opened.map((id) => todos.find((todo) => todo.id === id)).map((t) => t && <li key={t.id}>{t.author.name}</li>)}</ul>;
}
`,
  },
};
