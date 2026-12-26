/** Programs refused: arguments of a field the query cannot compute, and keys the compiler cannot tell (TACTIQL1004, 1005, 1012, 1013, 1015). */
import type { Case } from './case.ts';

export const keys: Record<string, Case> = {
  // A module's `let` in the argument, its own and one it imports: what to change is the declaration.
  K1005v: {
    reported: ['TACTIQL1005[take-as-prop]'],
    says: 'Declare it with const if it never changes.',
    omits: 'neither a constant nor a parameter',
    reads: ['User.avatar'],
    before: `import { startQuery, type User } from './graphql';
let size = 24;
export function $Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size })} />;
}
export function $Page() {
  return <$Avatar user={startQuery().viewer} />;
}
`,
    after: `import { startQuery, type User } from './graphql';
const size = 24;
export function $Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size })} />;
}
export function $Page() {
  return <$Avatar user={startQuery().viewer} />;
}
`,
  },
  K1005w: {
    reported: ['TACTIQL1005[take-as-prop]'],
    says: 'pass it to $Avatar as a prop',
    omits: 'neither a constant nor a parameter',
    reads: ['User.avatar'],
    before: {
      'Lib.ts': 'export let size = 24;\nexport const grow = () => { size *= 2; };\n',
      '.tsx': `import { startQuery, type User } from './graphql';
import { size } from './$Lib';
export function $Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size })} />;
}
export function $Page() {
  return <$Avatar user={startQuery().viewer} />;
}
`,
    },
    after: `import { startQuery, type User } from './graphql';
export function $Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size })} />;
}
export function $Page() {
  return <$Avatar user={startQuery().viewer} size={24} />;
}
`,
  },
  // A search package's keys held in a list of the module: the list written in the call.
  K1013k: {
    reported: ['TACTIQL1013[keys-in-the-call]'],
    says: "Write the list in the call: ['author.name', 'text']",
    applied: { 'Write the list in the call: ': 'keys: ' },
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
  // A library's function in the argument (lodash's clamp).
  K1004a: {
    reported: ['TACTIQL1004[compute-before-call]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1004[second-query]'],
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1004[second-query]'],
    reads: ['Todo.text', 'User.id', 'User.name'],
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
    reported: ['TACTIQL1004[second-query]'],
    reads: ['Todo.text', 'User.name'],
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
  // A lodash/fp map given an iteratee made of one key, then the data: the key goes beside the data in the map.
  K1013h: {
    reported: ['TACTIQL1013[key-beside-the-data]'],
    says: "fp.map('text', todos)",
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1343[narrow-key]'],
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1343[narrow-key]', 'TACTIQL1343[narrow-key]'],
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1013[type-key]'],
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1013[type-key]'],
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1013[type-key]'],
    reads: ['Todo.author', 'Todo.text', 'User.name'],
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
    reported: ['TACTIQL1013[type-key]'],
    reads: ['Todo.status', 'Todo.text'],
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
    reported: ['TACTIQL1015[guard-known-values]'],
    says: 'const id = route.params?.id;',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1015[guard-known-values]'],
    says: 'const id = pinned?.id;',
    reads: ['Todo.text'],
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
    reported: ['TACTIQL1015[guard-known-values]'],
    says: 'const id = selection?.id;',
    reads: ['Todo.author', 'User.name'],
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
    reported: ['TACTIQL1015[guard-known-values]', 'TACTIQL1101[compute-before]'],
    says: 'const limit = props.filter?.limit;',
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
  // A fragment argument from the index map() gives each item: one value, or a child that starts a query of its own.
  K1012i: {
    reported: ['TACTIQL1012[second-query]'],
    says: '"i + 1" is computed from "i", the index map() gives each item, and a query reads a field with one value, not one for each item. Read the field with one value for every item',
    reads: ['Comment.body', 'Query.todo', 'Todo.comments', 'Todo.id'],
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
    reported: ['TACTIQL1012[second-query]'],
    says: '"todo.text.length" is computed from data of the query ("todo"), which is there only once the query has run.',
    reads: ['Comment.body', 'Query.todo', 'Todo.comments', 'Todo.id', 'Todo.text'],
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
};
