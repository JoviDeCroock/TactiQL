/** Programs refused: every other code. */
import type { Case } from './case.ts';

export const others: Record<string, Case> = {
  // The list logged in an effect.
  K1096a: {
    reported: ['TACTIQL1096[send-fields]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1096[send-fields]'],
    says: 'todo && { <field>: todo.<field> }',
    applied: { '<field>: todo.<field>': 'text: todo.text' },
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1001[pass-as-parameter]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1352[map-to-fields]'],
    reads: ['Todo.status', 'Todo.text'],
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
  // A key that can name every field of the viewer: the names it shows are an example, and leave out "avatar", which
  // takes arguments and so cannot be read by a key (TACTIQL1002).
  K1343c: {
    reported: ['TACTIQL1002[read-by-name]', 'TACTIQL1343[narrow-key]'],
    says: "Type the key as the names of the fields it reads (for example 'id' | 'name' | 'status')",
    reads: ['User.id', 'User.name', 'User.status'],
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
  // A key that can name every field of a task: both examples name scalars that are not deprecated, not "owner" (an
  // object, reported again) or "old" (deprecated, TACTIQL1372 again), and leave out "size", which takes arguments.
  K1343t: {
    reported: ['TACTIQL1002[read-by-name]', 'TACTIQL1343[narrow-key]', 'TACTIQL1372[read-replacement]'],
    says: "(for example 'done' | 'id' | 'title')",
    reads: ['Task.done', 'Task.id', 'Task.title'],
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
  // Data typed unknown in a parameter, cast back into a const: TACTIQL1215, with its fix.
  K1215p: {
    reported: ['TACTIQL1215[type-with-reads]'],
    says: 'Type "value" as Todo',
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1215[type-with-reads]'],
    says: 'Type "value" as Todo',
    reads: ['Todo.text'],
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
  // An optimistic value spread from the data: TACTIQL1070 alone, not the generated type's nesting or a field with arguments
  // (User.avatar) checked as if the value were handed to a structural parameter.
  K1070s: {
    reported: ['TACTIQL1070[spread]'],
    says: 'Write the fields of rename() one by one instead of spreading "todo"',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1066[refetch-query]'],
    says: 'takes an onRefresh prop: <TodoList todos={todos} onRefresh={() => refetch(query)} />',
    reads: ['Todo.text'],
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
  // A context made in the component that starts the query and provided there: both steps at once, module level and above it.
  K1136p: {
    reported: ['TACTIQL1136[module-level-context]'],
    says: 'export const ctx = createContext(...), and read it with useContext() of that const. Provide it, if at all, above the component that starts the query',
    reads: ['Todo.comments', 'Comment.body'],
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
