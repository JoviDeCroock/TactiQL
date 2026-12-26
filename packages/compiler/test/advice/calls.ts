/** Programs refused: data handed to code the compiler does not see (TACTIQL1007, 1160, 1351, 1352). */
import type { Case } from './case.ts';

export const calls: Record<string, Case> = {
  // Data handed to a value typed Function: the type to give it names the data's type, and <field> for what the code
  // that runs reads, which the compiler cannot see.
  K1007f: {
    reported: ['TACTIQL1007[type-the-callee]'],
    says: "(todo: Pick<Todo, '<field>'>) => string",
    applied: { "'<field>'": "'status' | 'text'" },
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1018[render-wrapped]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1001[write-the-function-inline]', 'TACTIQL1007[pass-explicitly]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1001[fill-where-read]', 'TACTIQL1007[add-where-made]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
  // A context typed any.
  K1160c: {
    reported: ['TACTIQL1160[type-context-value]'],
    reads: ['User.avatar', 'User.name'],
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
    reported: ['TACTIQL1160[type-inferred-any]'],
    says: 'Type "state" as Todo',
    reads: ['Todo.text', 'User.name'],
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
    reported: ['TACTIQL1160[return-read-fields]'],
    says: 'Return the fields its readers need as a plain object',
    reads: ['Todo.text', 'User.name'],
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
    reported: ['TACTIQL1160[type-parameter]'],
    says: 'Take the list as one parameter typed with the generated type, (rows: readonly Todo[]) in place of (...rows: any[]), and pass a list where it is called: $show([todo]) in place of $show(todo)',
    reads: ['Todo.text', 'User.name'],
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
    reported: ['TACTIQL1007[arguments-one-by-one]'],
    says: 'Pass the arguments one by one: $line(args[0], args[1]) in place of $line(...args)',
    reads: ['Todo.text', 'User.name'],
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
    reported: ['TACTIQL1007[name-the-parameters]'],
    says: 'Declare the parameters one by one in place of "...rest", and hand them on: (todo: Todo) in place of (...rest: [Todo]), and $line(todo) in place of $line(...rest)',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1351[read-fields-by-name]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1351[name-the-fields]'],
    says: 'JSON.stringify(todos.map((todo) => ({ <field>: todo.<field> })))',
    applied: { '<field>: todo.<field>': 'id: todo.id, text: todo.text' },
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1351[read-fields-by-name]'],
    reads: ['User.name'],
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
    reported: ['TACTIQL1352[type-the-row]'],
    reads: ['Todo.comments', 'Todo.text'],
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
    reported: ['TACTIQL1352[hand-the-fields]'],
    says: '{ id: todo.id, <field>: todo.<field> }',
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ['Todo.id', 'Todo.text'],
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
    reported: ['TACTIQL1001[write-the-function-inline]', 'TACTIQL1352[functions-in-sight]'],
    says: '(todos as Todo[]).map((todo) => ({ <field>: todo.<field> }))',
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1352[hand-the-fields]'],
    says: '{ id: todo.id, <field>: todo.<field> }',
    applied: { '<field>: todo.<field>': 'author: { name: todo.author.name }' },
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1352[hand-the-fields]'],
    says: '{ entry: todo && { <field>: todo.<field> } }',
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1352[read-the-path-here]'],
    says: '(item) => item.row.author.name',
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1352[const-set-once]'],
    says: 'const state = <condition> ? { data: { list: todos.slice(5) } } : { data: { list: todos } }',
    applied: { '<condition>': 'todos.length > 5' },
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1352[read-the-path-here]'],
    says: 'rows.<path>',
    applied: { '.<path>': '[id]?.row.author.name' },
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1352[map-to-fields]'],
    says: '(todos as Todo[]).map((todo) => ({ id: todo.id, <field>: todo.<field> }))',
    applied: { '<field>: todo.<field>': 'status: todo.status' },
    reads: ['Todo.id', 'Todo.status'],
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
    reported: ['TACTIQL1351[name-the-fields]'],
    says: "JSON.stringify({ id: todo.id, author: { id: todo.author.id, name: todo.author.name } }, ['id', 'author', 'name'])",
    applied: {},
    reads: ['Todo.author', 'Todo.id', 'User.id', 'User.name'],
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
    reported: ['TACTIQL1351[name-the-fields]'],
    says: '{ <field>: viewer.<field> }',
    applied: { '<field>: viewer.<field>': 'id: viewer.id, name: viewer.name' },
    reads: ['User.id', 'User.name'],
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
  // Object.assign() onto an object made at module level: the data's copy, not a list to make or ids to keep.
  K1351m: {
    reported: ['TACTIQL1001[copy-into-new]', 'TACTIQL1007[copy-into-new]'],
    says: 'Object.assign({}, todo.author) or { ...todo.author }',
    omits: 'list.push(todo)',
    reads: ['User.name'],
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
    reported: ['TACTIQL1001[copy-into-new]', 'TACTIQL1007[copy-into-new]'],
    says: 'Object.assign({}, todo.author) or { ...todo.author }',
    omits: 'Object.groupBy',
    reads: ['User.name'],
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
  // A context made in a function and read as a member of what it returns: the context made at the top level is the fix.
  // (Preact's own types make its Provider a component given the data: "on Preact's types" in adviceFits.test.ts.)
  K1007pc: {
    reported: ['TACTIQL1001[context-at-module-level]'],
    says: '`const RowContext = createContext<Todo | null>(null)`, provide it with <RowContext.Provider value={...}>, and read it with useContext(RowContext)',
    omits: 'is not the name of a context',
    reads: ['Todo.author', 'User.name'],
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
};
