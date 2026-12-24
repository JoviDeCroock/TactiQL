/**
 * Advice that fits. Programs an app developer writes, each refused with a code of the published "What is refused" table or
 * one met most, and each again with the advice of its message applied as it is written. The before is reported with that
 * code and recipe (and, where the message spells the change, that text); the after has no error or warning of its own,
 * type-checks, and selects what the program reads. Both type-check as they are. The recipe test compiles each recipe's own
 * example; these are programs it does not hold: shapes of real libraries (zustand, lodash, TanStack Table, recharts, by their
 * declarations in the soundness fixtures) and messages whose advice, taken literally, did not compile, changed what the
 * program does, or was refused again.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildSchema, parse, TypeInfo, visit, visitWithTypeInfo } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, generatedFiles, resolveConfig, type BackendName, type CheckResult, type Diagnostic } from '../src/index.ts';
import { linkRuntime, runtimeStub } from './projectRuntime.ts';

const SDL = `
type Query { todos(limit: Int, offset: Int, status: Status): [Todo!]! todo(id: ID!): Todo viewer: User! openCount: Int! tasks: [Task!]! }
type Todo { id: ID! text: String! status: Status! author: User! comments(first: Int): [Comment!]! }
type User { id: ID! name: String! avatar(size: Int!): String! status: String pinned: Todo }
type Comment { id: ID! body: String! author: User! }
type Task { id: ID! title: String! done: Boolean! owner: User! size(unit: String!): Int! old: String @deprecated(reason: "Use title.") }
enum Status { OPEN DONE }
type Mutation { rename(id: ID!, text: String!): Todo! archive(id: ID!): ArchiveResult! }
interface Problem { message: String! }
type Locked implements Problem { message: String! by: User! }
type Missing implements Problem { message: String! }
type Expired implements Problem { message: String! }
union ArchiveResult = Todo | Locked | Missing
`;

/** A program's files by the suffix of their name (`.tsx`, `Lib.ts`); `$` is the program's own prefix. */
type Files = string | Record<string, string>;
interface Case {
  /** What the before is reported with, as CODE[recipe]: errors and warnings. */
  reported: string[];
  /** Text the before's message holds: the change the after makes. */
  says?: string;
  /** Text the before's message must not hold: advice that would not fix this program. */
  omits?: string;
  /**
   * The after applies `says` as it is written: `says`, with each of these replaced, is in the after. A fix that holds
   * `<field>` (the compiler cannot see which fields are read) is applied by writing the fields the program reads there.
   */
  applied?: Record<string, string>;
  /** Warnings the after keeps (another matter than the advice). */
  kept?: string[];
  /** Type.field the after selects. */
  reads: string[];
  before: Files;
  after: Files;
}

const CASES: Record<string, Case> = {
  // A mutation's result handed to a function that throws for each error type and returns the object (a Vendure storefront).
  K1008m: {
    reported: ["TACTIQL1001[pass-as-parameter]", "TACTIQL1001[return-what-it-is-given]", "TACTIQL1007[type-each-type]", "TACTIQL1008[narrow-by-type]"],
    says: 'No GraphQL type covers Todo | Problem, so "result" cannot become a fragment. A value of ArchiveResult is one or the other',
    reads: ["Locked.message", "Missing.message", "Todo.text"],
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
    reported: ["TACTIQL1001[store-ids-or-rows]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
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
    reported: ["TACTIQL1001[keep-the-order]"],
    says: 'useOptimistic(todos.map((todo) => todo.id), <update of ids>)',
    applied: { '<update of ids>': '(list: readonly string[], id: string) => [...list, id]' },
    reads: ["Todo.author", "Todo.id", "User.name"],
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
    reported: ["TACTIQL1001[keep-the-id]"],
    says: 'useActionState(<action of ids>, todos[0]!.id)',
    omits: 'next(todo.id)',
    applied: { '<action of ids>': 'async (previous: string, _form: FormData) => todos[(todos.findIndex((todo) => todo.id === previous) + 1) % todos.length]!.id' },
    reads: ["Todo.author", "Todo.id", "User.name"],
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
    reported: ["TACTIQL1001[keep-the-id]"],
    says: 'keep plain values, one for each field that is edited',
    omits: 'does not get through its parameters',
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1001[whole-path-in-call]"],
    says: "get(todo, 'author.name')",
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[items-as-objects]", "TACTIQL1001[items-as-objects]"],
    says: "Write each item as an object, [{ name: 'Text', cell: (t: Todo) => t.text }, ...], and call it by that name (`item.cell(t)`)",
    applied: { 'Write each item as an object, [': '[', ', ...], and call it by that name (`item.cell(t)`)': ", { name: 'Author', cell: (t: Todo) => t.author.name }]" },
    reads: ["Todo.author", "Todo.text", "User.name"],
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
    reported: ["TACTIQL1001[call-it-by-name]"],
    says: '`function childrenDefault(t: Todo) { ... }`, `children ? children(r) : childrenDefault(r)`',
    applied: { '`function childrenDefault(t: Todo) { ... }`, `children ? children(r) : childrenDefault(r)`': 'children ? children(r) : childrenDefault(r)' },
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[list-in-a-const]", "TACTIQL1001[list-in-a-const]"],
    says: '`const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]`, <$Table cols={cols} />',
    applied: { '`const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]`, <$Table cols={cols} />': 'const cols = [(t: Todo) => t.text, (t: Todo) => t.author.name]' },
    reads: ["Todo.author", "Todo.text", "User.name"],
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
    reported: ["TACTIQL1001[context-at-module-level]", "TACTIQL1055[context-at-module-level]"],
    says: '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)',
    applied: { '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)': 'const RowContext = createContext<Todo | null>(null)' },
    reads: ["Todo.author", "User.name"],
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
  // A component picked from a list typed with the components' type: the type dropped, the list's components are rendered.
  K1055t: {
    reported: ["TACTIQL1055[drop-the-holder-type]"],
    says: 'const steps = [$Owner, $Text]',
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import type { ComponentType } from 'react';
import { startQuery, type Todo } from './graphql';

function $Owner({ row }: { row: Todo }) {
  return <p>{row.author.name}</p>;
}

function $Text({ row }: { row: Todo }) {
  return <p>{row.text}</p>;
}

const steps: ComponentType<{ row: Todo }>[] = [$Owner, $Text];

export function $Wizard({ i }: { i: number }) {
  const todo = startQuery().todo({ id: '1' });
  const Step = steps[i]!;
  return todo && <Step row={todo} />;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Owner({ row }: { row: Todo }) {
  return <p>{row.author.name}</p>;
}

function $Text({ row }: { row: Todo }) {
  return <p>{row.text}</p>;
}

const steps = [$Owner, $Text];

export function $Wizard({ i }: { i: number }) {
  const todo = startQuery().todo({ id: '1' });
  const Step = steps[i]!;
  return todo && <Step row={todo} />;
}
`,
  },
  // A function of an object another module exports as default, written in the export: the object declared in a const.
  K1055x: {
    reported: ["TACTIQL1055[const-before-export]"],
    says: '`const formats = { ... }; export default formats;`',
    applied: { '`const formats = { ... }; export default formats;`': 'export default formats;' },
    reads: ["Todo.author", "User.name"],
    before: {
      'Formats.ts': `import type { Todo } from './graphql';

export default { owner: (t: Todo) => t.author.name };
`,
      '.tsx': `import formats from './$Formats';
import { startQuery } from './graphql';

export function $Owner() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{formats.owner(todo)}</p>;
}
`,
    },
    after: {
      'Formats.ts': `import type { Todo } from './graphql';

const formats = { owner: (t: Todo) => t.author.name };
export default formats;
`,
      '.tsx': `import formats from './$Formats';
import { startQuery } from './graphql';

export function $Owner() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{formats.owner(todo)}</p>;
}
`,
    },
  },
  // A search package's keys held in a list of the module: the list written in the call.
  K1013k: {
    reported: ["TACTIQL1013[keys-in-the-call]"],
    says: "Write the list in the call: ['author.name', 'text']",
    applied: { "Write the list in the call: ": 'keys: ' },
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import Keyed from 'keyed-search';
import { startQuery } from './graphql';

const searchKeys = ['author.name', 'text'];

export function $Search({ q }: { q: string }) {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{new Keyed(todos, { keys: searchKeys }).search(q).length}</p>;
}
`,
    after: `import Keyed from 'keyed-search';
import { startQuery } from './graphql';

export function $Search({ q }: { q: string }) {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{new Keyed(todos, { keys: ['author.name', 'text'] }).search(q).length}</p>;
}
`,
  },
  // A child picker is handed the state's setter.
  K1001c: {
    reported: ["TACTIQL1001[keep-the-id]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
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
    reported: ["TACTIQL1003[write-out]"],
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1003[write-out]"],
    says: "limit: options.limit ?? defaults.limit, status: options.status ?? defaults.status",
    reads: ["Todo.text"],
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
  // A library's function in the argument (lodash's clamp).
  K1004a: {
    reported: ["TACTIQL1004[compute-before-call]"],
    reads: ["Todo.text"],
    before: `import { clamp } from 'lodash';
import { startQuery } from './graphql';

export function $List({ size }: { size: number }) {
  const todos = startQuery().todos({ limit: clamp(size, 1, 50) });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { clamp } from 'lodash';
import { startQuery } from './graphql';

export function $List({ size }: { size: number }) {
  const limit = clamp(size, 1, 50);
  const todos = startQuery().todos({ limit });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
  },
  // A count of the same query as the limit.
  K1004b: {
    reported: ["TACTIQL1004[second-query]"],
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Open() {
  const query = startQuery();
  const count = query.openCount;
  return <ul>{query.todos({ limit: count, status: 'OPEN' }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

function $Child({ limit }: { limit: number }) {
  return <ul>{startQuery().todos({ limit, status: 'OPEN' }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function $Open() {
  const query = startQuery();
  const count = query.openCount;
  return <$Child limit={count} />;
}
`,
  },
  // The same, with the value taken out of the data by a pattern.
  K1004p: {
    reported: ["TACTIQL1004[second-query]"],
    reads: ["Todo.text", "User.id", "User.name"],
    before: `import { startQuery } from './graphql';

export function $Mine() {
  const query = startQuery();
  const { id: mine, name } = query.viewer;
  return <p>{name}: {query.todo({ id: mine })?.text}</p>;
}
`,
    after: `import { startQuery } from './graphql';

function $Child({ id }: { id: string }) {
  return <>{startQuery().todo({ id })?.text}</>;
}

export function $Mine() {
  const query = startQuery();
  const { id: mine, name } = query.viewer;
  return <p>{name}: <$Child id={mine} /></p>;
}
`,
  },
  // The viewer's id as the id of a todo of the same query.
  K1004e: {
    reported: ["TACTIQL1004[second-query]"],
    reads: ["Todo.text", "User.name"],
    before: `import { startQuery } from './graphql';

export function $Mine() {
  const query = startQuery();
  const me = query.viewer;
  const todo = query.todo({ id: me.id });
  return <p>{me.name}: {todo?.text}</p>;
}
`,
    after: `import { startQuery } from './graphql';

function $Child({ id }: { id: string }) {
  return <>{startQuery().todo({ id })?.text}</>;
}

export function $Mine() {
  const query = startQuery();
  const me = query.viewer;
  return <p>{me.name}: <$Child id={me.id} /></p>;
}
`,
  },
  // Data handed to a value typed Function: the type to give it names the data's type, and <field> for what the code
  // that runs reads, which the compiler cannot see.
  K1007f: {
    reported: ["TACTIQL1007[type-the-callee]"],
    says: "(todo: Pick<Todo, '<field>'>) => string",
    applied: { "'<field>'": "'status' | 'text'" },
    reads: ["Todo.status", "Todo.text"],
    before: `import { startQuery } from './graphql';

declare const describe: Function;

export function $List() {
  return <ul>{startQuery().todos({ limit: 3 }).map((todo) => <li key={todo.id}>{describe(todo)}</li>)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

declare const describe: (todo: Pick<Todo, 'status' | 'text'>) => string;

export function $List() {
  return <ul>{startQuery().todos({ limit: 3 }).map((todo) => <li key={todo.id}>{describe(todo)}</li>)}</ul>;
}
`,
  },
  // A component wrapped by a higher-order component of a package.
  K1007c: {
    reported: ["TACTIQL1018[render-wrapped]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import type { ComponentType } from 'react';
import { startQuery, type Todo } from './graphql';

declare function withTooltip<P extends object>(component: ComponentType<P>): ComponentType<P>;

function $Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} ({todo.author.name})</li>;
}

const $Tipped = withTooltip($Row);

export function $List() {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Tipped key={todo.id} todo={todo} />)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} ({todo.author.name})</li>;
}

export function $List() {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Row key={todo.id} todo={todo} />)}</ul>;
}
`,
  },
  // Props spread from a function out of sight.
  K1007d: {
    reported: ["TACTIQL1001[write-the-function-inline]", "TACTIQL1007[pass-explicitly]"],
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

declare function rowProps(index: number): { className: string; todo: Todo };

function $Row({ todo, className }: { todo: Todo; className: string }) {
  return <li className={className}>{todo.text}</li>;
}

export function $List() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{todos.map((todo, index) => <$Row key={todo.id} {...rowProps(index)} />)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

declare function rowProps(index: number): { className: string; todo: Todo };

function $Row({ todo, className }: { todo: Todo; className: string }) {
  return <li className={className}>{todo.text}</li>;
}

export function $List() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{todos.map((todo, index) => <$Row key={todo.id} {...rowProps(index)} todo={todo} />)}</ul>;
}
`,
  },
  // A child puts the data into a list its parent made.
  K1007e: {
    reported: ["TACTIQL1001[fill-where-read]", "TACTIQL1007[add-where-made]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $Collector({ items, todo }: { items: Todo[]; todo: Todo }) {
  return <button onClick={() => items.push(todo)}>Keep {todo.text}</button>;
}

export function $Board() {
  const todos = startQuery().todos({ limit: 10 });
  const kept: Todo[] = [];
  return <div>{todos.map((todo) => <$Collector key={todo.id} items={kept} todo={todo} />)}<p>{kept.map((todo) => todo.author.name).join(', ')}</p></div>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Collector({ todo, onAdd }: { todo: Todo; onAdd: (todo: Todo) => void }) {
  return <button onClick={() => onAdd(todo)}>Keep {todo.text}</button>;
}

export function $Board() {
  const todos = startQuery().todos({ limit: 10 });
  const kept: Todo[] = [];
  return <div>{todos.map((todo) => <$Collector key={todo.id} todo={todo} onAdd={(added) => kept.push(added)} />)}<p>{kept.map((todo) => todo.author.name).join(', ')}</p></div>;
}
`,
  },
  // A lodash/fp map given an iteratee made of one key, then the data: the key goes beside the data in the map.
  K1013h: {
    reported: ["TACTIQL1013[key-beside-the-data]"],
    says: "fp.map('text', todos)",
    reads: ["Todo.text"],
    before: `import fp from 'lodash/fp';
import { startQuery } from './graphql';

export function $Texts() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{fp.map(fp.property('text'))(todos).join()}</p>;
}
`,
    after: `import fp from 'lodash/fp';
import { startQuery } from './graphql';

export function $Texts() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{fp.map('text', todos).join()}</p>;
}
`,
  },
  // A column key cast to the keys of Todo: said once, by TACTIQL1343, whose fix also ends the serialization of an object.
  K1013a: {
    reported: ["TACTIQL1343[narrow-key]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { startQuery } from './graphql';

const columns = [{ key: 'text', label: 'Text' }, { key: 'status', label: 'Status' }];

export function $Table() {
  const todos = startQuery().todos({ limit: 20 });
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.key}>{String(todo[column.key as keyof typeof todo])}</td>)}</tr>)}</tbody></table>;
}
`,
    after: `import { startQuery } from './graphql';

const columns: { key: 'text' | 'status'; label: string }[] = [{ key: 'text', label: 'Text' }, { key: 'status', label: 'Status' }];

export function $Table() {
  const todos = startQuery().todos({ limit: 20 });
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.key}>{String(todo[column.key])}</td>)}</tr>)}</tbody></table>;
}
`,
  },
  // A sort key in state cast to the keys of Todo.
  K1013c: {
    reported: ["TACTIQL1343[narrow-key]", "TACTIQL1343[narrow-key]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

export function $Sortable() {
  const [sortKey, setSortKey] = useState<string>('text');
  const todos = startQuery().todos({ limit: 20 });
  const sorted = todos.toSorted((a, b) => String(a[sortKey as keyof Todo]).localeCompare(String(b[sortKey as keyof Todo])));
  return <div><button onClick={() => setSortKey('status')}>By status</button>{sorted.map((todo) => <p key={todo.id}>{todo.text}</p>)}</div>;
}
`,
    after: `import { useState } from 'react';
import { startQuery } from './graphql';

export function $Sortable() {
  const [sortKey, setSortKey] = useState<'text' | 'status'>('text');
  const todos = startQuery().todos({ limit: 20 });
  const sorted = todos.toSorted((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey])));
  return <div><button onClick={() => setSortKey('status')}>By status</button>{sorted.map((todo) => <p key={todo.id}>{todo.text}</p>)}</div>;
}
`,
  },
  // lodash's sortBy by a string prop.
  K1013d: {
    reported: ["TACTIQL1013[type-key]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { sortBy } from 'lodash';
import { startQuery } from './graphql';

export function $Sorted({ by }: { by: string }) {
  const todos = startQuery().todos({ limit: 20 });
  return <ul>{sortBy(todos, by).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { sortBy } from 'lodash';
import { startQuery } from './graphql';

export function $Sorted({ by }: { by: 'text' | 'status' }) {
  const todos = startQuery().todos({ limit: 20 });
  return <ul>{sortBy(todos, by).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
  },
  // lodash's groupBy by a string prop.
  K1013e: {
    reported: ["TACTIQL1013[type-key]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { groupBy } from 'lodash';
import { startQuery } from './graphql';

export function $Grouped({ groupKey }: { groupKey: string }) {
  const todos = startQuery().todos({ limit: 50 });
  const groups = groupBy(todos, groupKey);
  return <div>{Object.entries(groups).map(([key, list]) => <p key={key}>{key}: {list.length}</p>)}</div>;
}
`,
    after: `import { groupBy } from 'lodash';
import { startQuery } from './graphql';

export function $Grouped({ groupKey }: { groupKey: 'status' | 'text' }) {
  const todos = startQuery().todos({ limit: 50 });
  const groups = groupBy(todos, groupKey);
  return <div>{Object.entries(groups).map(([key, list]) => <p key={key}>{key}: {list.length}</p>)}</div>;
}
`,
  },
  // lodash's get by a path prop.
  K1013f: {
    reported: ["TACTIQL1013[type-key]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $Field({ path }: { path: string }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{String(get(todo, path))}</p>;
}
`,
    after: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $Field({ path }: { path: 'text' | 'author.name' }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{String(get(todo, path))}</p>;
}
`,
  },
  // lodash's orderBy by a string in state.
  K1013g: {
    reported: ["TACTIQL1013[type-key]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { orderBy } from 'lodash';
import { useState } from 'react';
import { startQuery } from './graphql';

export function $Ordered() {
  const [column, setColumn] = useState('text');
  const todos = startQuery().todos({ limit: 20 });
  return <div><button onClick={() => setColumn('status')}>Status</button>{orderBy(todos, [column], ['asc']).map((todo) => <p key={todo.id}>{todo.text}</p>)}</div>;
}
`,
    after: `import { orderBy } from 'lodash';
import { useState } from 'react';
import { startQuery } from './graphql';

export function $Ordered() {
  const [column, setColumn] = useState<'text' | 'status'>('text');
  const todos = startQuery().todos({ limit: 20 });
  return <div><button onClick={() => setColumn('status')}>Status</button>{orderBy(todos, [column], ['asc']).map((todo) => <p key={todo.id}>{todo.text}</p>)}</div>;
}
`,
  },
  // An id asserted under a guard that reads the query.
  K1015b: {
    reported: ["TACTIQL1015[guard-known-values]"],
    says: "const id = route.params?.id;",
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Detail({ route }: { route: { params?: { id: string } } }) {
  const query = startQuery();
  const ready = query.openCount > 0;
  return <p>{ready && query.todo({ id: route.params!.id })?.text}</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Detail({ route }: { route: { params?: { id: string } } }) {
  const id = route.params?.id;
  const query = startQuery();
  const ready = query.openCount > 0;
  return <p>{ready && id !== undefined && query.todo({ id })?.text}</p>;
}
`,
  },
  // An id asserted under a guard on the length of a list of the query.
  K1015d: {
    reported: ["TACTIQL1015[guard-known-values]"],
    says: "const id = pinned?.id;",
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Pinned({ pinned }: { pinned?: { id: string } }) {
  const query = startQuery();
  const todos = query.todos({ limit: 5 });
  return <div>{todos.length > 0 && <p>{query.todo({ id: pinned!.id })?.text}</p>}</div>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Pinned({ pinned }: { pinned?: { id: string } }) {
  const id = pinned?.id;
  const query = startQuery();
  const todos = query.todos({ limit: 5 });
  return <div>{todos.length > 0 && id !== undefined && <p>{query.todo({ id })?.text}</p>}</div>;
}
`,
  },
  // An id asserted after an early return on a count of the query.
  K1015e: {
    reported: ["TACTIQL1015[guard-known-values]"],
    says: "const id = selection?.id;",
    reads: ["Todo.author", "User.name"],
    before: `import { startQuery } from './graphql';

export function $Selected({ selection }: { selection: { id: string } | null }) {
  const query = startQuery();
  if (query.openCount === 0) return <p>Nothing open</p>;
  return <p>{query.todo({ id: selection!.id })?.author.name}</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Selected({ selection }: { selection: { id: string } | null }) {
  const id = selection?.id;
  const query = startQuery();
  if (query.openCount === 0) return <p>Nothing open</p>;
  return <p>{id !== undefined && query.todo({ id })?.author.name}</p>;
}
`,
  },
  // The shape of the recipe's own example, a check() before the read kept.
  K1015f: {
    kept: ['TACTIQL1101[compute-before]'],
    reported: ["TACTIQL1015[guard-known-values]", "TACTIQL1101[compute-before]"],
    says: "const limit = props.filter?.limit;",
    reads: [],
    before: `import { startQuery } from './graphql';

declare function canShow(): boolean;

export function $Count(props: { filter?: { limit: number } }) {
  const q = startQuery();
  if (!canShow()) return null;
  return <p>{q.todos({ limit: props.filter!.limit }).length}</p>;
}
`,
    after: `import { startQuery } from './graphql';

declare function canShow(): boolean;

export function $Count(props: { filter?: { limit: number } }) {
  const limit = props.filter?.limit;
  const q = startQuery();
  if (!canShow()) return null;
  return <p>{limit !== undefined && q.todos({ limit }).length}</p>;
}
`,
  },
  // A function by name to a declared function that hands it Todo data.
  K1018a: {
    reported: ["TACTIQL1007[type-with-fields]", "TACTIQL1018[make-callee-generic]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: { 'Lib.ts': `import type { Todo } from './graphql';
export declare function eachTodo(todos: readonly Todo[], visit: (todo: Todo) => void): void;
`, '.tsx': `import { startQuery, type Todo } from './graphql';
import { eachTodo } from './$Lib';

function logLine(todo: Todo) {
  console.info(todo.text, todo.author.name);
}

export function $Log() {
  const todos = startQuery().todos({ limit: 20 });
  return <button onClick={() => eachTodo(todos, logLine)}>Log</button>;
}
` },
    after: { 'Lib.ts': `export declare function eachTodo<T>(todos: readonly T[], visit: (todo: T) => void): void;
`, '.tsx': `import { startQuery, type Todo } from './graphql';
import { eachTodo } from './$Lib';

function logLine(todo: Todo) {
  console.info(todo.text, todo.author.name);
}

export function $Log() {
  const todos = startQuery().todos({ limit: 20 });
  return <button onClick={() => eachTodo(todos, logLine)}>Log</button>;
}
` },
  },
  // A function handed to an event bus with nothing that carries its data.
  K1018c: {
    reported: ["TACTIQL1018[call-where-data]"],
    reads: ["Todo.text"],
    before: `import { useEffect } from 'react';
import { startQuery, type Todo } from './graphql';

declare const bus: { on(event: string, handler: (payload: never) => void): () => void };

function show(todo: Todo) {
  alert(todo.text);
}

export function $Listener() {
  const todos = startQuery().todos({ limit: 5 });
  useEffect(() => bus.on('open', show), []);
  return <p>{todos.length}</p>;
}
`,
    after: `import { useEffect } from 'react';
import { startQuery, type Todo } from './graphql';
declare const bus: { on(event: string, handler: (payload: never) => void): () => void };
function show(todo: Todo) {
  alert(todo.text);
}
export function $Listener() {
  const todos = startQuery().todos({ limit: 5 });
  useEffect(() => bus.on('open', (id: string) => {
    const todo = todos.find((each) => each.id === id);
    if (todo) show(todo);
  }), [todos]);
  return <p>{todos.length}</p>;
}
`,
  },
  // A function handed to a wrapper of the project that calls it through a rest parameter: its reads land in no query.
  K1020a: {
    reported: ["TACTIQL1020[call-by-name]"],
    says: 'Hold it in a const and call that by its name where the data is',
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $wrap<A extends unknown[], R>(f: (...args: A) => R) {
  return (...args: A) => f(...args);
}

export function $Card() {
  const todo = startQuery().todo({ id: '1' })!;
  const describe = $wrap((t: Todo) => t.text + ' by ' + t.author.name);
  return <p>{describe(todo)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

export function $Card() {
  const todo = startQuery().todo({ id: '1' })!;
  const describe = (t: Todo) => t.text + ' by ' + t.author.name;
  return <p>{describe(todo)}</p>;
}
`,
  },
  // A function handed to a debounce of the project, typed with the plain values it reads: the data is selected where
  // it is handed to that type.
  K1020b: {
    reported: ["TACTIQL1020[call-by-name]"],
    says: '(t: { text: string })',
    applied: {},
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $debounce<A extends unknown[]>(f: (...args: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => f(...args), ms);
  };
}
const $save = $debounce((t: Todo) => localStorage.setItem('draft', t.text), 300);

export function $Editor() {
  const todo = startQuery().todo({ id: '1' })!;
  return <button onClick={() => $save(todo)}>Save</button>;
}
`,
    after: `import { startQuery } from './graphql';

function $debounce<A extends unknown[]>(f: (...args: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => f(...args), ms);
  };
}
const $save = $debounce((t: { text: string }) => localStorage.setItem('draft', t.text), 300);

export function $Editor() {
  const todo = startQuery().todo({ id: '1' })!;
  return <button onClick={() => $save(todo)}>Save</button>;
}
`,
  },
  // A handler of a bus whose events carry the data, typed with the plain values it reads: the bus gives it the data
  // whatever it says, so plain values select nothing there and are not offered.
  K1020c: {
    reported: ["TACTIQL1020[call-by-name]"],
    says: 'or write its reads there',
    omits: 'plain values',
    reads: ["Todo.text"],
    before: `import { useEffect } from 'react';
import { startQuery, type Todo } from './graphql';

class $Bus<E> {
  private handlers = new Map<keyof E, Set<unknown>>();
  on<K extends keyof E>(key: K, handler: (value: E[K]) => void) {
    if (!this.handlers.has(key)) this.handlers.set(key, new Set());
    this.handlers.get(key)!.add(handler);
  }
  emit<K extends keyof E>(key: K, value: E[K]) {
    this.handlers.get(key)?.forEach((handler) => (handler as (value: E[K]) => void)(value));
  }
}
const $bus = new $Bus<{ pick: Todo }>();
let $last = '';
$bus.on('pick', (t: { text: string }) => { $last = t.text; });

export function $Picker() {
  const todo = startQuery().todo({ id: '1' })!;
  useEffect(() => $bus.emit('pick', todo), [todo]);
  return <p>{$last}</p>;
}
`,
    after: `import { useEffect } from 'react';
import { startQuery } from './graphql';

class $Bus<E> {
  private handlers = new Map<keyof E, Set<unknown>>();
  on<K extends keyof E>(key: K, handler: (value: E[K]) => void) {
    if (!this.handlers.has(key)) this.handlers.set(key, new Set());
    this.handlers.get(key)!.add(handler);
  }
  emit<K extends keyof E>(key: K, value: E[K]) {
    this.handlers.get(key)?.forEach((handler) => (handler as (value: E[K]) => void)(value));
  }
}
const $bus = new $Bus<{ pick: { text: string } }>();
let $last = '';
$bus.on('pick', (t) => { $last = t.text; });

export function $Picker() {
  const todo = startQuery().todo({ id: '1' })!;
  useEffect(() => $bus.emit('pick', { text: todo.text }), [todo]);
  return <p>{$last}</p>;
}
`,
  },
  // A registry of formats by key that a function of the project makes, called later with the data: its type comes from
  // the formats, so typed with the plain values they read they select them where the data is handed to it.
  K1020d: {
    reported: ["TACTIQL1020[call-by-name]"],
    says: '(t: { text: string })',
    applied: {},
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $registry<V>(formats: { [key: string]: (value: V) => string }) {
  return (key: string, value: V) => formats[key]?.(value) ?? '';
}
const $format = $registry({ text: (t: Todo) => t.text });

export function $Label() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{$format('text', todo)}</p>;
}
`,
    after: `import { startQuery } from './graphql';

function $registry<V>(formats: { [key: string]: (value: V) => string }) {
  return (key: string, value: V) => formats[key]?.(value) ?? '';
}
const $format = $registry({ text: (t: { text: string }) => t.text });

export function $Label() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{$format('text', todo)}</p>;
}
`,
  },
  // An object of callbacks handed with the data to a function generic in both: the data's type wins, so plain values
  // select nothing and are not offered.
  K1020e: {
    reported: ["TACTIQL1020[call-by-name]"],
    says: 'Call "text" by its name where the data is',
    omits: 'plain values',
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $formatAll<V>(formats: { [key: string]: (value: V) => string }, value: V) {
  return Object.values(formats).map((format) => format(value));
}

export function $Labels() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{$formatAll({ text: (t: Todo) => t.text }, todo)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

const text = (t: Todo) => t.text;

export function $Labels() {
  const todo = startQuery().todo({ id: '1' })!;
  return <p>{text(todo)}</p>;
}
`,
  },
  // A handler picked from an object typed Record<string, ...>.
  K1055a: {
    reported: ["TACTIQL1055[pass-function-written]"],
    says: "onOpen={handlers[kind as keyof typeof handlers]}",
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $Row({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}

const handlers: Record<string, (todo: Todo) => void> = {
  log: (todo) => console.info(todo.author.name),
  alert: (todo) => alert(todo.text),
};

export function $List({ kind }: { kind: string }) {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Row key={todo.id} todo={todo} onOpen={handlers[kind]!} />)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Row({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}

const handlers = {
  log: (todo: Todo) => console.info(todo.author.name),
  alert: (todo: Todo) => alert(todo.text),
};

export function $List({ kind }: { kind: string }) {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Row key={todo.id} todo={todo} onOpen={handlers[kind as keyof typeof handlers]} />)}</ul>;
}
`,
  },
  // A handler in props spread from a function out of sight.
  K1055c: {
    reported: ["TACTIQL1055[pass-callback-explicitly]"],
    says: "Pick<Todo, '<field>'>",
    applied: { "'<field>'": "'text' | 'status'" },
    reads: ["Todo.status", "Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $Row({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}

declare function handlersFor(kind: string): { onOpen: (todo: Todo) => void };

export function $List({ kind }: { kind: string }) {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Row key={todo.id} todo={todo} {...handlersFor(kind)} />)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Row({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}

declare function handlersFor(kind: string): { onOpen: (todo: Pick<Todo, 'text' | 'status'>) => void };

export function $List({ kind }: { kind: string }) {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <$Row key={todo.id} todo={todo} {...handlersFor(kind)} onOpen={(picked) => handlersFor(kind).onOpen(picked)} />)}</ul>;
}
`,
  },
  // A row component picked from an object by density.
  K1055d: {
    reported: ["TACTIQL1055[render-each-by-name]"],
    says: "? <$Compact ... /> : <$Wide ... />",
    reads: ["Todo.author", "Todo.status", "Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $Compact({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}
function $Wide({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text} by {todo.author.name}</li>;
}
const rows = { compact: $Compact, wide: $Wide };

export function $List({ density }: { density: string }) {
  const Row = rows[density as keyof typeof rows] ?? $Compact;
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => <Row key={todo.id} todo={todo} onOpen={(open) => alert(open.status)} />)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Compact({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text}</li>;
}
function $Wide({ todo, onOpen }: { todo: Todo; onOpen: (todo: Todo) => void }) {
  return <li onClick={() => onOpen(todo)}>{todo.text} by {todo.author.name}</li>;
}

export function $List({ density }: { density: string }) {
  return <ul>{startQuery().todos({ limit: 10 }).map((todo) => density === 'wide'
    ? <$Wide key={todo.id} todo={todo} onOpen={(open) => alert(open.status)} />
    : <$Compact key={todo.id} todo={todo} onOpen={(open) => alert(open.status)} />)}</ul>;
}
`,
  },
  // Columns pushed after the list is declared.
  K1055b: {
    reported: ["TACTIQL1055[write-holder-out]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

const columns: { title: string; cell: (todo: Todo) => ReactNode }[] = [{ title: 'Text', cell: (todo) => todo.text }];
columns.push({ title: 'Author', cell: (todo) => todo.author.name });

export function $Table() {
  const todos = startQuery().todos({ limit: 10 });
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>)}</tbody></table>;
}
`,
    after: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

const base: { title: string; cell: (todo: Todo) => ReactNode }[] = [{ title: 'Text', cell: (todo) => todo.text }];
const columns = [...base, { title: 'Author', cell: (todo: Todo) => todo.author.name }];

export function $Table() {
  const todos = startQuery().todos({ limit: 10 });
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>)}</tbody></table>;
}
`,
  },
  // Columns made by a function out of sight.
  K1055e: {
    reported: ["TACTIQL1055[const-written-list]"],
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

type Column = { title: string; cell: (todo: Todo) => ReactNode };
function $Table({ todos, columns }: { todos: readonly Todo[]; columns: Column[] }) {
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>)}</tbody></table>;
}
declare function makeColumns(withAuthor: boolean): Column[];

export function $Page({ withAuthor }: { withAuthor: boolean }) {
  return <$Table todos={startQuery().todos({ limit: 10 })} columns={makeColumns(withAuthor)} />;
}
`,
    after: `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';

type Column = { title: string; cell: (todo: Todo) => ReactNode };
function $Table({ todos, columns }: { todos: readonly Todo[]; columns: Column[] }) {
  return <table><tbody>{todos.map((todo) => <tr key={todo.id}>{columns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>)}</tbody></table>;
}

export function $Page({ withAuthor }: { withAuthor: boolean }) {
  return <$Table todos={startQuery().todos({ limit: 10 })} columns={[{ title: 'Text', cell: (t) => t.text }, ...(withAuthor ? [{ title: 'Author', cell: (t: Todo) => t.author.name }] : [])]} />;
}
`,
  },
  // A predicate lodash makes from a path, held in a const.
  K1055h: {
    reported: ["TACTIQL1055[write-the-function]"],
    says: "Write the function here, reading the fields it needs by name: `(item) => item.<field>`",
    reads: ["Todo.status", "Todo.text"],
    before: `import { matchesProperty } from 'lodash';
import { startQuery } from './graphql';

export function $Open() {
  const open = matchesProperty('status', 'OPEN');
  return <ul>{startQuery().todos({ limit: 10 }).filter(open).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Open() {
  return <ul>{startQuery().todos({ limit: 10 }).filter((item) => item.status === 'OPEN').map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
  },
  // A lodash/fp curried filter given a pattern lodash made, then the data.
  K1055g: {
    reported: ["TACTIQL1055[write-the-function]"],
    says: "hand it the data in the same call: fp.filter((item: Todo) => item.<field>, todos)",
    reads: ["Todo.status"],
    before: `import fp from 'lodash/fp';
import { startQuery } from './graphql';

export function $Count() {
  const todos = startQuery().todos({ limit: 10 });
  const open = fp.matches({ status: 'OPEN' });
  return <p>{fp.filter(open)(todos).length}</p>;
}
`,
    after: `import fp from 'lodash/fp';
import { startQuery, type Todo } from './graphql';

export function $Count() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{fp.filter((item: Todo) => item.status === 'OPEN', todos).length}</p>;
}
`,
  },
  // A lodash/fp composition whose steps read the rows: the composed function is handed plain rows, its steps typed by them.
  K1055i: {
    reported: ["TACTIQL1001[plain-rows]", "TACTIQL1001[plain-rows]", "TACTIQL1352[map-to-fields]"],
    says: 'todos.map((todo) => ({ id: todo.id, <field>: todo.<field> }))',
    applied: { '<field>: todo.<field>': 'status: todo.status, author: { name: todo.author.name }' },
    reads: ["Todo.author", "Todo.id", "Todo.status", "User.name"],
    before: `import fp from 'lodash/fp';
import { startQuery, type Todo } from './graphql';

export function $Open() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{fp.flow(fp.filter((t: Todo) => t.status === 'OPEN'), fp.map((t: Todo) => t.author.name))(todos).join()}</p>;
}
`,
    after: `import fp from 'lodash/fp';
import { startQuery } from './graphql';

type Row = { id: string; status: string; author: { name: string } };

export function $Open() {
  const todos = startQuery().todos({ limit: 10 });
  return <p>{fp.flow(fp.filter((t: Row) => t.status === 'OPEN'), fp.map((t: Row) => t.author.name))(todos.map((todo) => ({ id: todo.id, status: todo.status, author: { name: todo.author.name } }))).join()}</p>;
}
`,
  },
  // The list logged in an effect.
  K1096a: {
    reported: ["TACTIQL1096[send-fields]"],
    reads: ["Todo.text"],
    before: `import { useEffect } from 'react';
import { startQuery } from './graphql';

export function $Debug() {
  const todos = startQuery().todos({ limit: 5 });
  useEffect(() => console.log('todos', todos), [todos]);
  return <p>{todos.length} todos</p>;
}
`,
    after: `import { useEffect } from 'react';
import { startQuery } from './graphql';

export function $Debug() {
  const todos = startQuery().todos({ limit: 5 });
  useEffect(() => console.log('todos', todos.map((item) => ({ text: item.text }))), [todos]);
  return <p>{todos.length} todos</p>;
}
`,
  },
  // One todo that may be null shown in console.table.
  K1096b: {
    reported: ["TACTIQL1096[send-fields]"],
    says: "todo && { <field>: todo.<field> }",
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Inspect() {
  const todo = startQuery().todo({ id: '1' });
  return <button onClick={() => console.table(todo)}>Inspect</button>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Inspect() {
  const todo = startQuery().todo({ id: '1' });
  return <button onClick={() => console.table(todo && { text: todo.text })}>Inspect</button>;
}
`,
  },
  // Todos kept in a Map<string, unknown> and read back cast: the read of a field is the error (the put's TACTIQL1096 is
  // the same cause), and typing what the Map holds is the fix.
  K1096c: {
    reported: ["TACTIQL1001[pass-as-parameter]"],
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Lookup({ id }: { id: string }) {
  const todos = startQuery().todos({ limit: 20 });
  const byId = new Map<string, unknown>();
  for (const todo of todos) byId.set(todo.id, todo);
  const found = byId.get(id) as { text: string } | undefined;
  return <p>{found?.text}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

export function $Lookup({ id }: { id: string }) {
  const todos = startQuery().todos({ limit: 20 });
  const byId = new Map<string, Todo>();
  for (const todo of todos) byId.set(todo.id, todo);
  const found = byId.get(id) as { text: string } | undefined;
  return <p>{found?.text}</p>;
}
`,
  },
  // The list posted to a worker.
  K1096d: {
    reported: ["TACTIQL1352[map-to-fields]"],
    reads: ["Todo.status", "Todo.text"],
    before: `import { startQuery } from './graphql';

declare const worker: Worker;

export function $Export() {
  const todos = startQuery().todos({ limit: 50 });
  return <button onClick={() => worker.postMessage(todos)}>Export</button>;
}
`,
    after: `import { startQuery } from './graphql';

declare const worker: Worker;

export function $Export() {
  const todos = startQuery().todos({ limit: 50 });
  return <button onClick={() => worker.postMessage(todos.map((todo) => ({ text: todo.text, status: todo.status })))}>Export</button>;
}
`,
  },
  // A context typed any.
  K1160c: {
    reported: ["TACTIQL1160[type-context-value]"],
    reads: ["User.avatar", "User.name"],
    before: `import { createContext, useContext } from 'react';
import { startQuery } from './graphql';

const $Viewer = createContext<any>(null);

function $Avatar() {
  const viewer = useContext($Viewer);
  return <img alt={viewer.name} src={viewer.avatar({ size: 32 })} />;
}

export function $App() {
  const viewer = startQuery().viewer;
  return <$Viewer.Provider value={viewer}><$Avatar /></$Viewer.Provider>;
}
`,
    after: `import { createContext, useContext } from 'react';
import { startQuery, type User } from './graphql';

const $Viewer = createContext<User | null>(null);

function $Avatar() {
  const viewer = useContext($Viewer);
  return viewer && <img alt={viewer.name} src={viewer.avatar({ size: 32 })} />;
}

export function $App() {
  const viewer = startQuery().viewer;
  return <$Viewer.Provider value={viewer}><$Avatar /></$Viewer.Provider>;
}
`,
  },
  // A reducer whose state is typed any: useReducer infers any for the todo it is given and gives it back so.
  K1160d: {
    reported: ["TACTIQL1160[type-inferred-any]"],
    says: 'Type "state" as Todo',
    reads: ["Todo.text", "User.name"],
    before: `import { useReducer } from 'react';
import { startQuery } from './graphql';

function $reduce(state: any, action: 'keep') {
  return action === 'keep' ? state : state;
}

export function $Page() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer($reduce, todo);
  return <p>{state.text} by {state.author.name}</p>;
}
`,
    after: `import { useReducer } from 'react';
import { startQuery, type Todo } from './graphql';

function $reduce(state: Todo, action: 'keep') {
  return action === 'keep' ? state : state;
}

export function $Page() {
  const todo = startQuery().todo({ id: '1' })!;
  const [state] = useReducer($reduce, todo);
  return <p>{state.text} by {state.author.name}</p>;
}
`,
  },
  // A handle typed Ref<any> that keeps a todo: whoever holds the ref reads it typed any.
  K1160e: {
    reported: ["TACTIQL1160[return-read-fields]"],
    says: 'Return the fields its readers need as a plain object',
    reads: ["Todo.text", "User.name"],
    before: `import { useImperativeHandle, useRef, type Ref } from 'react';
import { startQuery } from './graphql';

function $Row({ handle }: { handle: Ref<any> }) {
  const todo = startQuery().todo({ id: '1' })!;
  useImperativeHandle(handle, () => todo);
  return <p>{todo.text}</p>;
}

export function $Page() {
  const handle = useRef<any>(null);
  return <><$Row handle={handle} /><button onClick={() => alert(handle.current?.author.name)}>who</button></>;
}
`,
    after: `import { useImperativeHandle, useRef, type Ref } from 'react';
import { startQuery } from './graphql';

function $Row({ handle }: { handle: Ref<any> }) {
  const todo = startQuery().todo({ id: '1' })!;
  useImperativeHandle(handle, () => ({ authorName: todo.author.name }));
  return <p>{todo.text}</p>;
}

export function $Page() {
  const handle = useRef<any>(null);
  return <><$Row handle={handle} /><button onClick={() => alert(handle.current?.authorName)}>who</button></>;
}
`,
  },
  // A rest parameter typed any[]: typed with the generated type its items are not followed either (TACTIQL1001), the list as one parameter is.
  K1160f: {
    reported: ["TACTIQL1160[type-parameter]"],
    says: 'Take the list as one parameter typed with the generated type, (rows: readonly Todo[]) in place of (...rows: any[]), and pass a list where it is called: $show([todo]) in place of $show(todo)',
    reads: ["Todo.text", "User.name"],
    before: `import { startQuery } from './graphql';

function $show(...rows: any[]) {
  return rows[0].text + rows[0].author.name;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{$show(todo)}</>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $show(rows: readonly Todo[]) {
  return rows[0].text + rows[0].author.name;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' })!;
  return <>{$show([todo])}</>;
}
`,
  },
  // Arguments spread from a list the compiler cannot read (a let) into a function of the project.
  K1007s: {
    reported: ["TACTIQL1007[arguments-one-by-one]"],
    says: 'Pass the arguments one by one: $line(args[0], args[1]) in place of $line(...args)',
    reads: ["Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $line(todo: Todo, mark: string) {
  return todo.text + mark + todo.author.name;
}

export function $Screen({ loud }: { loud: boolean }) {
  const todo = startQuery().todo({ id: '1' })!;
  let args: readonly [Todo, string] = [todo, '.'];
  if (loud) args = [todo, '!'];
  return <p>{$line(...args)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $line(todo: Todo, mark: string) {
  return todo.text + mark + todo.author.name;
}

export function $Screen({ loud }: { loud: boolean }) {
  const todo = startQuery().todo({ id: '1' })!;
  let args: readonly [Todo, string] = [todo, '.'];
  if (loud) args = [todo, '!'];
  return <p>{$line(args[0], args[1])}</p>;
}
`,
  },
  // A rest parameter handed on to a function of the project as its arguments.
  K1007t: {
    reported: ["TACTIQL1007[name-the-parameters]"],
    says: 'Declare the parameters one by one in place of "...rest", and hand them on: (todo: Todo) in place of (...rest: [Todo]), and $line(todo) in place of $line(...rest)',
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $line(todo: Todo) {
  return todo.text;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' })!;
  const show = (...rest: [Todo]) => $line(...rest);
  return <p>{show(todo)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $line(todo: Todo) {
  return todo.text;
}

export function $Screen() {
  const todo = startQuery().todo({ id: '1' })!;
  const show = (todo: Todo) => $line(todo);
  return <p>{show(todo)}</p>;
}
`,
  },
  // A todo's fields listed with Object.entries.
  K1351b: {
    reported: ["TACTIQL1351[read-fields-by-name]"],
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

export function $Fields() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <dl>{Object.entries(todo).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Fields() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <dl>{Object.entries({ id: todo.id, text: todo.text }).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>;
}
`,
  },
  // The list stored as JSON.
  K1351c: {
    reported: ["TACTIQL1351[name-the-fields]"],
    says: "JSON.stringify(todos.map((todo) => ({ <field>: todo.<field> })))",
    applied: { '<field>: todo.<field>': 'id: todo.id, text: todo.text' },
    reads: ["Todo.text"],
    before: `import { useEffect } from 'react';
import { startQuery } from './graphql';

export function $Offline() {
  const todos = startQuery().todos({ limit: 50 });
  useEffect(() => localStorage.setItem('todos', JSON.stringify(todos)), [todos]);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
    after: `import { useEffect } from 'react';
import { startQuery } from './graphql';

export function $Offline() {
  const todos = startQuery().todos({ limit: 50 });
  useEffect(() => localStorage.setItem('todos', JSON.stringify(todos.map((todo) => ({ id: todo.id, text: todo.text })))), [todos]);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
`,
  },
  // The viewer's keys counted.
  K1351d: {
    reported: ["TACTIQL1351[read-fields-by-name]"],
    reads: ["User.name"],
    before: `import { startQuery } from './graphql';

export function $Count() {
  const viewer = startQuery().viewer;
  return <p>{viewer.name} has {Object.keys(viewer).length} fields</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Count() {
  const viewer = startQuery().viewer;
  return <p>{viewer.name} has {Object.keys({ id: viewer.id, name: viewer.name }).length} fields</p>;
}
`,
  },
  // recharts given the rows, a Bar's dataKey function untyped.
  K1352a: {
    reported: ["TACTIQL1352[type-the-row]"],
    reads: ["Todo.comments", "Todo.text"],
    before: `import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery } from './graphql';

export function $Chart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart width={400} height={200} data={todos}><XAxis dataKey="text" /><Bar dataKey={(todo) => todo.comments({ first: 5 }).length} /></BarChart>;
}
`,
    after: `import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery, type Todo } from './graphql';

export function $Chart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart width={400} height={200} data={todos}><XAxis dataKey="text" /><Bar dataKey={(todo: Todo) => todo.comments({ first: 5 }).length} /></BarChart>;
}
`,
  },
  // Analytics given a whole todo.
  K1352b: {
    reported: ["TACTIQL1352[hand-the-fields]"],
    says: "{ id: todo.id, <field>: todo.<field> }",
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ["Todo.id", "Todo.text"],
    before: `import { startQuery } from './graphql';

declare function track(event: string, properties: Record<string, unknown>): void;

export function $Open() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <button onClick={() => track('open', todo)}>{todo.text}</button>;
}
`,
    after: `import { startQuery } from './graphql';

declare function track(event: string, properties: Record<string, unknown>): void;

export function $Open() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <button onClick={() => track('open', { id: todo.id, text: todo.text })}>{todo.text}</button>;
}
`,
  },
  // TanStack Table's columns made by a function out of sight.
  K1352e: {
    reported: ["TACTIQL1001[write-the-function-inline]", "TACTIQL1352[functions-in-sight]"],
    says: "(todos as Todo[]).map((todo) => ({ <field>: todo.<field> }))",
    reads: ["Todo.status", "Todo.text"],
    before: `import { useReactTable, getCoreRowModel, type ColumnDef } from '@tanstack/react-table';
import { startQuery, type Todo } from './graphql';

declare function columnsFor(view: string): ColumnDef<Todo>[];

export function $Grid({ view }: { view: string }) {
  const todos = startQuery().todos({ limit: 20 });
  const table = useReactTable({ data: todos as Todo[], columns: columnsFor(view), getCoreRowModel: getCoreRowModel() });
  return <ul>{table.getRowModel().rows.map((row) => <li key={row.id}>{String(row.getValue('text'))}</li>)}</ul>;
}
`,
    after: `import { useReactTable, getCoreRowModel, type ColumnDef } from '@tanstack/react-table';
import { startQuery } from './graphql';

type Row = { text: string; status: string };
declare function columnsFor(view: string): ColumnDef<Row>[];

export function $Grid({ view }: { view: string }) {
  const todos = startQuery().todos({ limit: 20 });
  const table = useReactTable({ data: todos.map((todo) => ({ text: todo.text, status: todo.status })), columns: columnsFor(view), getCoreRowModel: getCoreRowModel() });
  return <ul>{table.getRowModel().rows.map((row) => <li key={row.id}>{String(row.getValue('text'))}</li>)}</ul>;
}
`,
  },
  // A lodash template, whose paths the compiler does not read: no fields of the type stand in for the ones it reads.
  K1352f: {
    reported: ["TACTIQL1352[hand-the-fields]"],
    says: '{ id: todo.id, <field>: todo.<field> }',
    applied: { '<field>: todo.<field>': 'author: { name: todo.author.name }' },
    reads: ["Todo.author", "User.name"],
    before: `import { template } from 'lodash';
import { startQuery } from './graphql';

const render = template('<%= author.name %>');

export function $Card() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{render(todo)}</p>;
}
`,
    after: `import { template } from 'lodash';
import { startQuery } from './graphql';

const render = template('<%= author.name %>');

export function $Card() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{render({ id: todo.id, author: { name: todo.author.name } })}</p>;
}
`,
  },
  // A form's defaults given the todo inside an object (TanStack Form's useForm, its type cut down): the fix keeps the
  // object's shape, so it type-checks where the object was.
  K1352g: {
    reported: ["TACTIQL1352[hand-the-fields]"],
    says: '{ entry: todo && { <field>: todo.<field> } }',
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ["Todo.text"],
    before: `import { startQuery } from './graphql';

declare function useDraft<TFormData>(options: { defaultValues: TFormData }): { submit(): void };

export function $Edit() {
  const todo = startQuery().todo({ id: '1' });
  const draft = useDraft({ defaultValues: { entry: todo } });
  return <button onClick={() => draft.submit()}>{todo?.text}</button>;
}
`,
    after: `import { startQuery } from './graphql';

declare function useDraft<TFormData>(options: { defaultValues: TFormData }): { submit(): void };

export function $Edit() {
  const todo = startQuery().todo({ id: '1' });
  const draft = useDraft({ defaultValues: { entry: todo && { text: todo.text } } });
  return <button onClick={() => draft.submit()}>{todo?.text}</button>;
}
`,
  },
  // A path into objects the code made, given to flatMap, which the compiler does not follow there: read in a function.
  K1352h: {
    reported: ["TACTIQL1352[read-the-path-here]"],
    says: '(item) => item.row.author.name',
    reads: ["Todo.author", "User.name"],
    before: `import { flatMap } from 'lodash';
import { startQuery } from './graphql';

export function $Names() {
  const rows = Object.fromEntries(startQuery().todos({ limit: 10 }).map((todo) => [todo.id, { row: todo }]));
  return <p>{flatMap(rows, 'row.author.name').join()}</p>;
}
`,
    after: `import { flatMap } from 'lodash';
import { startQuery } from './graphql';

export function $Names() {
  const rows = Object.fromEntries(startQuery().todos({ limit: 10 }).map((todo) => [todo.id, { row: todo }]));
  return <p>{flatMap(rows, (item) => item.row.author.name).join()}</p>;
}
`,
  },
  // A path into a let the code sets again: neither the path nor a read in its place is followed through what a let holds;
  // the fix sets it once, in a const.
  K1352i: {
    reported: ["TACTIQL1352[const-set-once]"],
    says: 'const state = <condition> ? { data: { list: todos.slice(5) } } : { data: { list: todos } }',
    applied: { '<condition>': 'todos.length > 5' },
    reads: ["Todo.author", "User.name"],
    before: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $First() {
  const todos = startQuery().todos({ limit: 10 });
  let state = { data: { list: todos } };
  if (todos.length > 5) state = { data: { list: todos.slice(5) } };
  return <p>{String(get(state, 'data.list.0.author.name'))}</p>;
}
`,
    after: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $First() {
  const todos = startQuery().todos({ limit: 10 });
  const state = todos.length > 5 ? { data: { list: todos.slice(5) } } : { data: { list: todos } };
  return <p>{String(get(state, 'data.list.0.author.name'))}</p>;
}
`,
  },
  // A path made when the program runs: the fix holds <path>, written out as the path the program names.
  K1352j: {
    reported: ["TACTIQL1352[read-the-path-here]"],
    says: 'rows.<path>',
    applied: { '.<path>': '[id]?.row.author.name' },
    reads: ["Todo.author", "User.name"],
    before: `import { get } from 'lodash';
import { startQuery } from './graphql';

export function $Picked({ id }: { id: string }) {
  const rows = Object.fromEntries(startQuery().todos({ limit: 10 }).map((todo) => [todo.id, { row: todo }]));
  return <p>{String(get(rows, id + '.row.author.name'))}</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Picked({ id }: { id: string }) {
  const rows = Object.fromEntries(startQuery().todos({ limit: 10 }).map((todo) => [todo.id, { row: todo }]));
  return <p>{String(rows[id]?.row.author.name)}</p>;
}
`,
  },
  // The rows written as a cast where they are handed: the plain rows keep the cast in parentheses before `.map`.
  K1352k: {
    reported: ["TACTIQL1352[map-to-fields]"],
    says: '(todos as Todo[]).map((todo) => ({ id: todo.id, <field>: todo.<field> }))',
    applied: { '<field>: todo.<field>': 'status: todo.status' },
    reads: ["Todo.id", "Todo.status"],
    before: `import { startQuery, type Todo } from './graphql';

declare const worker: Worker;

export function $Export() {
  const todos = startQuery().todos({ limit: 50 });
  return <button onClick={() => worker.postMessage(todos as Todo[])}>Export</button>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

declare const worker: Worker;

export function $Export() {
  const todos = startQuery().todos({ limit: 50 });
  return <button onClick={() => worker.postMessage((todos as Todo[]).map((todo) => ({ id: todo.id, status: todo.status })))}>Export</button>;
}
`,
  },
  // JSON.stringify keeps the keys a list names at every depth: the fix writes those paths out, and prints the same text.
  K1351e: {
    reported: ["TACTIQL1351[name-the-fields]"],
    says: "JSON.stringify({ id: todo.id, author: { id: todo.author.id, name: todo.author.name } }, ['id', 'author', 'name'])",
    applied: {},
    reads: ["Todo.author", "Todo.id", "User.id", "User.name"],
    before: `import { startQuery } from './graphql';

export function $Export() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <pre>{JSON.stringify(todo, ['id', 'author', 'name'])}</pre>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Export() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <pre>{JSON.stringify({ id: todo.id, author: { id: todo.author.id, name: todo.author.name } }, ['id', 'author', 'name'])}</pre>;
}
`,
  },
  // A replacer function drops one key: which of the rest are meant the compiler cannot see.
  K1351f: {
    reported: ["TACTIQL1351[name-the-fields]"],
    says: '{ <field>: viewer.<field> }',
    applied: { '<field>: viewer.<field>': 'id: viewer.id, name: viewer.name' },
    reads: ["User.id", "User.name"],
    before: `import { startQuery } from './graphql';

export function $Viewer() {
  const viewer = startQuery().viewer;
  return <pre>{JSON.stringify(viewer, (key, value) => (key === 'status' ? undefined : value))}</pre>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Viewer() {
  const viewer = startQuery().viewer;
  return <pre>{JSON.stringify({ id: viewer.id, name: viewer.name }, (key, value) => (key === 'status' ? undefined : value))}</pre>;
}
`,
  },
  // An object of functions under a type that lets it hold any (`Record<string, ...>`): the type is the cause, not how it is
  // called, so the fix drops the type and types each function's parameter.
  K1055f: {
    reported: ["TACTIQL1055[call-function-list]"],
    says: 'Declare "columns" without that type, with each function\'s parameter typed instead (`const columns = { text: (todo: Todo) => ... }`)',
    reads: ["Todo.author", "Todo.text", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

const columns: Record<string, (todo: Todo) => string> = { text: (todo) => todo.text, author: (todo) => todo.author.name };

export function $Cells() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{Object.values(columns).map((cell) => cell(todo))}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

const columns = { text: (todo: Todo) => todo.text, author: (todo: Todo) => todo.author.name };

export function $Cells() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <p>{Object.values(columns).map((cell) => cell(todo))}</p>;
}
`,
  },
  // A function composed of two callbacks and handed to map: no data can be passed to compose, so the fix is the made
  // function written out as one of the project, passed by its name.
  K1018d: {
    reported: ["TACTIQL1018[type-callback-parameter]"],
    says: 'Write the function it makes as a function of this project that reads the fields itself, and pass that by its name (`todos.map(format)`',
    reads: ["Todo.author", "User.name"],
    before: `import { startQuery, type Todo, type User } from './graphql';

const compose = <A, B, C>(f: (b: B) => C, g: (a: A) => B) => (a: A) => f(g(a));

export function $Authors() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{todos.map(compose((user: User) => user.name, (todo: Todo) => todo.author)).map((name) => <li key={name}>{name}</li>)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function format(todo: Todo) {
  return todo.author.name;
}

export function $Authors() {
  const todos = startQuery().todos({ limit: 10 });
  return <ul>{todos.map(format).map((name) => <li key={name}>{name}</li>)}</ul>;
}
`,
  },
  // Data already a parameter, handed over by code the compiler does not follow: each message names that code and the
  // A list handed to a function declared out of sight that returns schema data of its own type: the plain values to
  // hand it are made from that list, with <field> for what it reads.
  K1001j: {
    reported: ["TACTIQL1001[use-followed-code]", "TACTIQL1007[type-with-fields]"],
    says: "(rows.map((row) => ({ id: row.id, <field>: row.<field> })), with each field \"rankRows\" reads in place of <field>)",
    reads: ["Todo.status", "Todo.text"],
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
    reported: ["TACTIQL1001[use-followed-code]"],
    says: 'Have it return a list made with array methods instead (`return rows.map((row) => ...)`)',
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[use-followed-code]"],
    says: 'Loop over the list of data itself (`for (const row of todos)`)',
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[use-followed-code]"],
    says: 'Call the method on the data itself (`todos.map(...)`)',
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1001[call-it-by-name]", "TACTIQL1007[type-with-fields]"],
    says: '`format(todo)`',
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1001[use-followed-code]"],
    says: 'Put a plain object of the fields it reads in detail where the event is made (`new CustomEvent(type, { detail: { ... } })`)',
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1002[read-by-name]"],
    says: "viewer.avatar({ size: <Int!> })",
    applied: { '<Int!>': '32' },
    reads: ["User.avatar", "User.name"],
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
  // A key that can name every field of the viewer: the names it shows are an example, and leave out "avatar", which
  // takes arguments and so cannot be read by a key (TACTIQL1002).
  K1343c: {
    reported: ["TACTIQL1002[read-by-name]", "TACTIQL1343[narrow-key]"],
    says: "Type the key as the names of the fields it reads (for example 'id' | 'name' | 'status')",
    reads: ["User.id", "User.name", "User.status"],
    before: `import { startQuery, type User } from './graphql';

export function $Cell({ k }: { k: keyof User }) {
  const viewer = startQuery().viewer;
  return <td>{String(viewer[k])}</td>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Cell({ k }: { k: 'id' | 'name' | 'status' }) {
  const viewer = startQuery().viewer;
  return <td>{String(viewer[k])}</td>;
}
`,
  },
  // A list cast through any: its copy is a list ({ ...todos } type-checks and has no map() at run time).
  K1001dl: {
    reported: ["TACTIQL1001[drop-the-cast]"],
    says: 'Use "todos" itself (or a copy, [...todos])',
    omits: '{ ...todos }',
    reads: ["Todo.text"],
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
  // A key that can name every field of a task: both examples name scalars that are not deprecated, not "owner" (an
  // object, reported again) or "old" (deprecated, TACTIQL1372 again), and leave out "size", which takes arguments.
  K1343t: {
    reported: ["TACTIQL1002[read-by-name]", "TACTIQL1343[narrow-key]", "TACTIQL1372[read-replacement]"],
    says: "(for example 'done' | 'id' | 'title')",
    reads: ["Task.done", "Task.id", "Task.title"],
    before: `import { useState } from 'react';
import { startQuery, type Task } from './graphql';

export function $Column() {
  const tasks = startQuery().tasks;
  const [k] = useState<keyof Task>('title');
  return <p>{tasks.map((t) => String(t[k])).join()}</p>;
}
`,
    after: `import { useState } from 'react';
import { startQuery } from './graphql';

export function $Column() {
  const tasks = startQuery().tasks;
  const [k] = useState<'done' | 'id' | 'title'>('title');
  return <p>{tasks.map((t) => String(t[k])).join()}</p>;
}
`,
  },
  // A ref that collects rows with push(): typed as a list that cannot change and assigned whole, it is followed.
  K1001r: {
    reported: ["TACTIQL1001[readonly-ref]"],
    says: 'Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly Todo[]>([]), with seen.current = [...seen.current, todo]',
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[readonly-ref]"],
    says: '"seen.current" is typed Todo[], a value that can be changed in place, and what it held is handed on',
    reads: ["Todo.author", "User.name"],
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
  // Object.assign() onto an object made at module level: the data's copy, not a list to make or ids to keep.
  K1351m: {
    reported: ["TACTIQL1001[copy-into-new]", "TACTIQL1007[copy-into-new]"],
    says: 'Object.assign({}, todo.author) or { ...todo.author }',
    omits: 'list.push(todo)',
    reads: ["User.name"],
    before: `import { startQuery, type User } from './graphql';

const draft: Partial<User> = {};

export function $Draft() {
  const todo = startQuery().todo({ id: '1' })!;
  const copy = Object.assign(draft, todo.author);
  return <p>{copy.name}</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Draft() {
  const todo = startQuery().todo({ id: '1' })!;
  const copy = { ...todo.author };
  return <p>{copy.name}</p>;
}
`,
  },
  // The same made in the component: the same copy, not grouping or ids.
  K1351n: {
    reported: ["TACTIQL1001[copy-into-new]", "TACTIQL1007[copy-into-new]"],
    says: 'Object.assign({}, todo.author) or { ...todo.author }',
    omits: 'Object.groupBy',
    reads: ["User.name"],
    before: `import { startQuery, type User } from './graphql';

export function $Draft() {
  const todo = startQuery().todo({ id: '1' })!;
  const draft: Partial<User> = {};
  const copy = Object.assign(draft, todo.author);
  return <p>{copy.name}</p>;
}
`,
    after: `import { startQuery } from './graphql';

export function $Draft() {
  const todo = startQuery().todo({ id: '1' })!;
  const copy = Object.assign({}, todo.author);
  return <p>{copy.name}</p>;
}
`,
  },
  // A class component that maps a list of its props: the class is named, with the function component to write.
  K1001cm: {
    reported: ["TACTIQL1001[function-component]"],
    says: 'function $Table({ rows }: { rows: readonly Todo[] }) { ... }',
    reads: ["Todo.author", "User.name"],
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
    reported: ["TACTIQL1001[function-component]"],
    says: 'is a class component',
    omits: 'is filled in a step',
    reads: ["Todo.text"],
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
  // A context made in a function and read as a member of what it returns: the context made at the top level is the fix.
  // (Preact's own types make its Provider a component given the data: "on Preact's types" below.)
  K1007pc: {
    reported: ["TACTIQL1001[context-at-module-level]"],
    says: '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)',
    omits: 'is not the name of a context',
    reads: ["Todo.author", "User.name"],
    before: `import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { startQuery, type Todo } from './graphql';

function makeRowContext() {
  const Ctx = createContext<Todo | null>(null);
  return { Ctx, Provider: ({ row, children }: { row: Todo; children?: unknown }) => <Ctx.Provider value={row}>{children}</Ctx.Provider> };
}
const RowCtx = makeRowContext();

function $Byline() {
  const row = useContext(RowCtx.Ctx);
  return <i>{row?.author.name}</i>;
}

export function $Page() {
  const todo = startQuery().todo({ id: '1' })!;
  return <RowCtx.Provider row={todo}><$Byline /></RowCtx.Provider>;
}
`,
    after: `import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { startQuery, type Todo } from './graphql';

const RowContext = createContext<Todo | null>(null);

function $Byline() {
  const row = useContext(RowContext);
  return <i>{row?.author.name}</i>;
}

export function $Page() {
  const todo = startQuery().todo({ id: '1' })!;
  return <RowContext.Provider value={todo}><$Byline /></RowContext.Provider>;
}
`,
  },
  // A typed list of components mapped in JSX: the type is what makes it any component, so the fix drops it.
  K1055tm: {
    reported: ["TACTIQL1055[drop-the-holder-type]"],
    says: 'Drop the type, const $STEPS = [$Owner, $Summary]',
    reads: ["Todo.text", "Todo.author", "User.name"],
    before: `import type { ComponentType } from 'react';
import { startQuery, type Todo } from './graphql';

function $Owner({ todo }: { todo: Todo }) {
  return <b>{todo.author.name}</b>;
}
function $Summary({ todo }: { todo: Todo }) {
  return <i>{todo.text}</i>;
}
const $STEPS: ComponentType<{ todo: Todo }>[] = [$Owner, $Summary];

export function $Steps() {
  const todo = startQuery().todo({ id: '1' })!;
  return <div>{$STEPS.map((Step, i) => <Step key={i} todo={todo} />)}</div>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Owner({ todo }: { todo: Todo }) {
  return <b>{todo.author.name}</b>;
}
function $Summary({ todo }: { todo: Todo }) {
  return <i>{todo.text}</i>;
}
const $STEPS = [$Owner, $Summary];

export function $Steps() {
  const todo = startQuery().todo({ id: '1' })!;
  return <div>{$STEPS.map((Step, i) => <Step key={i} todo={todo} />)}</div>;
}
`,
  },
  // Data typed unknown in a parameter, cast back into a const: TACTIQL1215, with its fix.
  K1215p: {
    reported: ["TACTIQL1215[type-with-reads]"],
    says: 'Type "value" as Todo',
    reads: ["Todo.author", "User.name"],
    before: `import { startQuery, type Todo } from './graphql';

function $line(value: unknown) {
  const t = value as Todo;
  return t.author.name;
}

export function $Line() {
  return <p>{$line(startQuery().todo({ id: '1' })!)}</p>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $line(value: Todo) {
  const t = value;
  return t.author.name;
}

export function $Line() {
  return <p>{$line(startQuery().todo({ id: '1' })!)}</p>;
}
`,
  },
  // The same as a prop of a component.
  K1215c: {
    reported: ["TACTIQL1215[type-with-reads]"],
    says: 'Type "value" as Todo',
    reads: ["Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function $Card({ value }: { value: unknown }) {
  const t = value as Todo;
  return <p>{t.text}</p>;
}

export function $Page() {
  return <$Card value={startQuery().todo({ id: '1' })!} />;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

function $Card({ value }: { value: Todo }) {
  return <p>{value.text}</p>;
}

export function $Page() {
  return <$Card value={startQuery().todo({ id: '1' })!} />;
}
`,
  },
  // A function kept in state and called with the data: the state is the cause, a const the fix.
  K1001fs: {
    reported: ["TACTIQL1001[call-it-by-name]"],
    says: 'Keep it in a const, `const fmt = (t: Todo) => t.text`',
    omits: 'Schema data has to be read from',
    reads: ["Todo.text"],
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
    reported: ["TACTIQL1001[keep-the-id]"],
    says: '"store.opened" belongs to "store", declared at module level',
    reads: ["Todo.author", "User.name"],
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
  // An optimistic value spread from the data: TACTIQL1070 alone, not the generated type's nesting or a field with arguments
  // (User.avatar) checked as if the value were handed to a structural parameter.
  K1070s: {
    reported: ["TACTIQL1070[spread]"],
    says: 'Write the fields of rename() one by one instead of spreading "todo"',
    reads: ["Todo.text"],
    before: `import { startMutation, startQuery } from './graphql';

export function $Rename() {
  const todo = startQuery().todo({ id: '1' })!;
  const mutation = startMutation();
  return <button onClick={() => mutation.rename({ id: todo.id, text: 'n' }, { optimistic: { ...todo, text: 'n' } })}>{todo.text}</button>;
}
`,
    after: `import { startMutation, startQuery } from './graphql';

export function $Rename() {
  const todo = startQuery().todo({ id: '1' })!;
  const mutation = startMutation();
  return <button onClick={() => mutation.rename({ id: todo.id, text: 'n' }, { optimistic: { id: todo.id, text: 'n' } })}>{todo.text}</button>;
}
`,
  },
  // refetch() reads no field of what it is given: TACTIQL1066 alone, not TACTIQL1352 for the prop typed unknown.
  K1066p: {
    reported: ["TACTIQL1066[refetch-query]"],
    says: 'takes an onRefresh prop: <TodoList todos={todos} onRefresh={() => refetch(query)} />',
    reads: ["Todo.text"],
    before: `import { refetch, startQuery } from './graphql';

function Refresh({ target }: { target: unknown }) {
  return <button onClick={() => refetch(target)}>Refresh</button>;
}

export function $List() {
  const todos = startQuery().todos({ limit: 2 });
  return <div>{todos.map((todo) => <p key={todo.id}>{todo.text}</p>)}<Refresh target={todos} /></div>;
}
`,
    after: `import { refetch, startQuery } from './graphql';

function Refresh({ onRefresh }: { onRefresh: () => void }) {
  return <button onClick={onRefresh}>Refresh</button>;
}

export function $List() {
  const query = startQuery();
  const todos = query.todos({ limit: 2 });
  return <div>{todos.map((todo) => <p key={todo.id}>{todo.text}</p>)}<Refresh onRefresh={() => refetch(query)} /></div>;
}
`,
  },
  // A fragment argument from the index map() gives each item: one value, or a child that starts a query of its own.
  K1012i: {
    reported: ["TACTIQL1012[second-query]"],
    says: '"i + 1" is computed from "i", the index map() gives each item, and a query reads a field with one value, not one for each item. Read the field with one value for every item',
    reads: ["Comment.body", "Query.todo", "Todo.comments", "Todo.id"],
    before: `import { startQuery, type Todo } from './graphql';

function Latest({ todo, first }: { todo: Todo; first: number }) {
  return <li>{todo.comments({ first }).map((comment) => comment.body).join(', ')}</li>;
}

export function $List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo, i) => <Latest key={todo.id} todo={todo} first={i + 1} />)}</ul>;
}
`,
    after: `import { startQuery } from './graphql';

function Latest({ id, first }: { id: string; first: number }) {
  const todo = startQuery().todo({ id });
  return <li>{todo?.comments({ first }).map((comment) => comment.body).join(', ')}</li>;
}

export function $List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo, i) => <Latest key={todo.id} id={todo.id} first={i + 1} />)}</ul>;
}
`,
  },
  // One from the query's own data.
  K1012d: {
    reported: ["TACTIQL1012[second-query]"],
    says: '"todo.text.length" is computed from data of the query ("todo"), which is there only once the query has run.',
    reads: ["Comment.body", "Query.todo", "Todo.comments", "Todo.id", "Todo.text"],
    before: `import { startQuery, type Todo } from './graphql';

function Latest({ todo, first }: { todo: Todo; first: number }) {
  return <p>{todo.comments({ first }).map((comment) => comment.body).join(', ')}</p>;
}

export function $One() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Latest todo={todo} first={todo.text.length} />;
}
`,
    after: `import { startQuery } from './graphql';

function Latest({ id, first }: { id: string; first: number }) {
  const todo = startQuery().todo({ id });
  return <p>{todo?.comments({ first }).map((comment) => comment.body).join(', ')}</p>;
}

export function $One() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Latest id={todo.id} first={todo.text.length} />;
}
`,
  },
  // A registry typed to take any function and filled at run time: the fix drops the type and picks by keyof at once.
  K1055rb: {
    reported: ["TACTIQL1055[write-holder-out]"],
    says: 'Write every function where "handlers" is declared, without its type (Record<string, (t: Todo) => string>) and with each function\'s parameter typed instead (`const handlers = { key: (todo: Todo) => ... }`), pick handlers[name as keyof typeof handlers], and have no module change it',
    reads: ["User.name"],
    before: `import { startQuery, type Todo } from './graphql';

const handlers: Record<string, (t: Todo) => string> = {};
const bus = {
  on(name: string, f: (t: Todo) => string) { handlers[name] = f; },
  emit(name: string, t: Todo) { return handlers[name]?.(t) ?? ''; },
};
bus.on('row', (t) => t.author.name);

export function $List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{bus.emit('row', todo)}</li>)}</ul>;
}
`,
    after: `import { startQuery, type Todo } from './graphql';

const handlers = { row: (todo: Todo) => todo.author.name };
const bus = {
  emit(name: string, t: Todo) { return handlers[name as keyof typeof handlers]?.(t) ?? ''; },
};

export function $List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{bus.emit('row', todo)}</li>)}</ul>;
}
`,
  },
  // A context made in the component that starts the query and provided there: both steps at once, module level and above it.
  K1136p: {
    reported: ["TACTIQL1136[module-level-context]"],
    says: 'export const ctx = createContext(...), and read it with useContext() of that const. Provide it, if at all, above the component that starts the query',
    reads: ["Todo.comments", "Comment.body"],
    before: `import { createContext, useContext, useMemo, type Context } from 'react';
import { startQuery, type Todo } from './graphql';

function Latest({ todo, ctx }: { todo: Todo; ctx: Context<number> }) {
  return <p>{todo.comments({ first: useContext(ctx) }).map((comment) => comment.body).join(', ')}</p>;
}

export function $One() {
  const todo = startQuery().todo({ id: '1' });
  const Count = useMemo(() => createContext(2), []);
  return todo && <Count.Provider value={3}><Latest todo={todo} ctx={Count} /></Count.Provider>;
}
`,
    after: `import { createContext, useContext } from 'react';
import { startQuery, type Todo } from './graphql';

export const $Count = createContext(2);

function Latest({ todo }: { todo: Todo }) {
  return <p>{todo.comments({ first: useContext($Count) }).map((comment) => comment.body).join(', ')}</p>;
}

function Screen() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Latest todo={todo} />;
}

export function $One() {
  return <$Count.Provider value={3}><Screen /></$Count.Provider>;
}
`,
  },
};

const filesOf = (key: string, side: 'B' | 'A') => {
  const files = CASES[key]![side === 'B' ? 'before' : 'after'];
  return Object.entries(typeof files === 'string' ? { '.tsx': files } : files)
    .map(([suffix, text]) => ({ name: `${key}${side}${suffix}`, text: text.replaceAll('$', `${key}${side}`) }));
};

let root: string;
const project = () => {
  if (root) return root;
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-advice-')));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, target: 'es2023', module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', skipLibCheck: true, noEmit: true, lib: ['es2023', 'esnext', 'dom'], types: [] },
    include: ['src'],
  }));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  // The declarations of zustand, TanStack Table and recharts the soundness fixtures hold; React's and lodash's types.
  copyFileSync(join(import.meta.dirname, 'fixtures', 'soundness', 'src', 'modules.d.ts'), join(root, 'src', 'modules.d.ts'));
  for (const name of ['react', 'lodash']) {
    mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
    symlinkSync(join(import.meta.dirname, '..', 'node_modules', '@types', name), join(root, 'node_modules', '@types', name));
  }
  for (const key of Object.keys(CASES)) for (const side of ['B', 'A'] as const) for (const { name, text } of filesOf(key, side)) writeFileSync(join(root, 'src', name), text);
  // A type error tsc must find: the check below can fail.
  writeFileSync(join(root, 'src', 'TypeProbe.ts'), "export const probe: number = 'not a number';\n");
  for (const { path, code } of generatedFiles(resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts' }))) writeFileSync(path, code);
  return root;
};
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const schema = buildSchema(SDL);
const selected = (documents: readonly string[]) => {
  const found = new Set<string>();
  for (const document of documents) {
    const info = new TypeInfo(schema);
    visit(parse(document), visitWithTypeInfo(info, { Field(node) { const parent = info.getParentType(); if (parent) found.add(`${parent.name}.${node.name.value}`); } }));
  }
  return [...found];
};
const shown = (diagnostics: readonly Diagnostic[]) => diagnostics.filter((diagnostic) => diagnostic.severity !== 'note').map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`).sort();

describe.each<BackendName>(['typescript', 'tsrs'])('advice applied as written, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const compiler = await Compiler.create(resolveConfig({ root: project(), schema: 'schema.graphql', output: 'src/graphql.ts', backend }));
    try {
      result = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(3));
  const of = (key: string, side: 'B' | 'A') => {
    const names = filesOf(key, side).map(({ name }) => `/src/${name}`);
    const mine = (file: string) => names.some((name) => file.endsWith(name));
    return { diagnostics: result.diagnostics.filter((diagnostic) => mine(diagnostic.file)), operations: result.operations.filter((operation) => mine(operation.file)) };
  };

  it.each(Object.keys(CASES))('%s', (key) => {
    const { reported, says, omits, applied, kept, reads } = CASES[key]!;
    const before = of(key, 'B');
    expect(shown(before.diagnostics)).toEqual([...reported].sort());
    if (says) expect(before.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).toContain(says.replaceAll('$', `${key}B`));
    if (omits) expect(before.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).not.toContain(omits);
    // Applied as written: the fix is in the after, with the fields the program reads where it holds <field>.
    if (says && applied) {
      const written = Object.entries(applied).reduce((text, [from, to]) => text.replaceAll(from, to), says);
      expect(written).not.toContain('<field>');
      expect(filesOf(key, 'A').map(({ text }) => text).join('\n')).toContain(written.replaceAll('$', `${key}A`));
    }
    const after = of(key, 'A');
    expect(shown(after.diagnostics), after.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).toEqual(kept ?? []);
    expect(selected(after.operations.map((operation) => operation.document))).toEqual(expect.arrayContaining(reads));
  });
});

describe("on Preact's types", () => {
  // Preact's Provider is a component: given the data, inside the function that makes its context, it is reported with the
  // same fix as the reader (K1007pc), not as code out of sight to type.
  it('says to make a context made in a function at the top level of a module, at its provider too', async () => {
    const own = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-advice-preact-')));
    try {
      mkdirSync(join(own, 'src'));
      mkdirSync(join(own, 'node_modules'));
      symlinkSync(realpathSync(join(import.meta.dirname, '..', '..', 'runtime', 'node_modules', 'preact')), join(own, 'node_modules', 'preact'));
      linkRuntime(own);
      writeFileSync(join(own, 'schema.graphql'), SDL);
      writeFileSync(join(own, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, target: 'es2023', module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx', jsxImportSource: 'preact', skipLibCheck: true, noEmit: true, lib: ['es2023', 'dom'], types: [] },
        include: ['src'],
      }));
      writeFileSync(join(own, 'src', 'Row.tsx'), CASES.K1007pc!.before as string);
      const config = resolveConfig({ root: own, schema: 'schema.graphql', output: 'src/graphql.ts', runtime: '@tactiql/runtime/preact' });
      for (const { path, code } of generatedFiles(config)) writeFileSync(path, code);
      const compiler = await Compiler.create(config);
      try {
        const { diagnostics } = compiler.check();
        expect(shown(diagnostics)).toEqual(['TACTIQL1001[context-at-module-level]', 'TACTIQL1007[context-at-module-level]']);
        expect(diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1007')!.message).toBe(
          'Cannot see what reads the Todo data passed as "row": "Ctx.Provider" provides a context made with createContext() inside "makeRowContext" ' +
          '(`createContext<Todo | null>(null)`), and the compiler follows the data a context is given only where createContext() is called at the top ' +
          'level of a module and read with useContext() of it. Make the context there, `const RowContext = createContext<Todo | null>(null)`, provide ' +
          'it with <RowContext.Provider value={...}>, and read it with useContext(RowContext).');
      } finally {
        compiler.close();
      }
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  }, compileLimit(3));
});

describe('the programs', () => {
  it('type-check, before and after', () => {
    const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
    let output = '';
    try {
      execFileSync(process.execPath, [tsc, '-p', project()], { encoding: 'utf8' });
    } catch (error) {
      output = (error as { stdout: string }).stdout;
    }
    // (The generated module against the runtime's stub is not what is checked: the programs are.)
    const names = Object.keys(CASES).flatMap((key) => [...filesOf(key, 'B'), ...filesOf(key, 'A')].map(({ name }) => `/src/${name}(`));
    expect(output.split('\n').filter((line) => names.some((name) => line.includes(name)))).toEqual([]);
    expect(output).toContain('/src/TypeProbe.ts(1,14): error TS2322');
  }, compileLimit(3));
});
