/** Programs refused: functions and their holders the compiler does not find or cannot place (TACTIQL1018, 1020, 1055). */
import type { Case } from './case.ts';

export const functions: Record<string, Case> = {
  // A component picked from a list typed with the components' type: the type dropped, the list's components are rendered.
  K1055t: {
    reported: ['TACTIQL1055[drop-the-holder-type]'],
    says: 'const steps = [$Owner, $Text]',
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1055[const-before-export]'],
    says: '`const formats = { ... }; export default formats;`',
    applied: { '`const formats = { ... }; export default formats;`': 'export default formats;' },
    reads: ['Todo.author', 'User.name'],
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
  // A function by name to a declared function that hands it Todo data.
  K1018a: {
    reported: ['TACTIQL1007[type-with-fields]', 'TACTIQL1018[make-callee-generic]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
    before: {
      'Lib.ts': `import type { Todo } from './graphql';
export declare function eachTodo(todos: readonly Todo[], visit: (todo: Todo) => void): void;
`,
      '.tsx': `import { startQuery, type Todo } from './graphql';
import { eachTodo } from './$Lib';

function logLine(todo: Todo) {
  console.info(todo.text, todo.author.name);
}

export function $Log() {
  const todos = startQuery().todos({ limit: 20 });
  return <button onClick={() => eachTodo(todos, logLine)}>Log</button>;
}
`,
    },
    after: {
      'Lib.ts': `export declare function eachTodo<T>(todos: readonly T[], visit: (todo: T) => void): void;
`,
      '.tsx': `import { startQuery, type Todo } from './graphql';
import { eachTodo } from './$Lib';

function logLine(todo: Todo) {
  console.info(todo.text, todo.author.name);
}

export function $Log() {
  const todos = startQuery().todos({ limit: 20 });
  return <button onClick={() => eachTodo(todos, logLine)}>Log</button>;
}
`,
    },
  },
  // A function handed to an event bus with nothing that carries its data.
  K1018c: {
    reported: ['TACTIQL1018[call-where-data]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1020[call-by-name]'],
    says: 'Hold it in a const and call that by its name where the data is',
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1020[call-by-name]'],
    says: '(t: { text: string })',
    applied: {},
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1020[call-by-name]'],
    says: 'or write its reads there',
    omits: 'plain values',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1020[call-by-name]'],
    says: '(t: { text: string })',
    applied: {},
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1020[call-by-name]'],
    says: 'Call "text" by its name where the data is',
    omits: 'plain values',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1055[pass-function-written]'],
    says: 'onOpen={handlers[kind as keyof typeof handlers]}',
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1055[pass-callback-explicitly]'],
    says: "Pick<Todo, '<field>'>",
    applied: { "'<field>'": "'text' | 'status'" },
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1055[render-each-by-name]'],
    says: '? <$Compact ... /> : <$Wide ... />',
    reads: ['Todo.author', 'Todo.status', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1055[write-holder-out]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1055[const-written-list]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1055[write-the-function]'],
    says: 'Write the function here, reading the fields it needs by name: `(item) => item.<field>`',
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1055[write-the-function]'],
    says: 'hand it the data in the same call: fp.filter((item: Todo) => item.<field>, todos)',
    reads: ['Todo.status'],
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
    reported: ['TACTIQL1001[plain-rows]', 'TACTIQL1001[plain-rows]', 'TACTIQL1352[map-to-fields]'],
    says: 'todos.map((todo) => ({ id: todo.id, <field>: todo.<field> }))',
    applied: { '<field>: todo.<field>': 'status: todo.status, author: { name: todo.author.name }' },
    reads: ['Todo.author', 'Todo.id', 'Todo.status', 'User.name'],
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
  // An object of functions under a type that lets it hold any (`Record<string, ...>`): the type is the cause, not how it is
  // called, so the fix drops the type and types each function's parameter.
  K1055f: {
    reported: ['TACTIQL1055[call-function-list]'],
    says: 'Declare "columns" without that type, with each function\'s parameter typed instead (`const columns = { text: (todo: Todo) => ... }`)',
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1018[type-callback-parameter]'],
    says: 'Write the function it makes as a function of this project that reads the fields itself, and pass that by its name (`todos.map(format)`',
    reads: ['Todo.author', 'User.name'],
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
  // A typed list of components mapped in JSX: the type is what makes it any component, so the fix drops it.
  K1055tm: {
    reported: ['TACTIQL1055[drop-the-holder-type]'],
    says: 'Drop the type, const $STEPS = [$Owner, $Summary]',
    reads: ['Todo.text', 'Todo.author', 'User.name'],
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
  // A registry typed to take any function and filled at run time: the fix drops the type and picks by keyof at once.
  K1055rb: {
    reported: ['TACTIQL1055[write-holder-out]'],
    says: 'Write every function where "handlers" is declared, without its type (Record<string, (t: Todo) => string>) and with each function\'s parameter typed instead (`const handlers = { key: (todo: Todo) => ... }`), pick handlers[name as keyof typeof handlers], and have no module change it',
    reads: ['User.name'],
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
};
