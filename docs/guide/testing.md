# Testing and debugging

Render your components on a mock client that answers from a fixture, and find out why your app sent
a request.

- [Test a screen](#test-a-screen), with [Vitest](#with-vitest)
- [Write a fixture](#write-a-fixture): arguments, errors, pending requests
- Test [mutations](#mutations), [subscriptions](#subscriptions), [refreshes](#pending-requests) and
  [server components](#server-components-and-actions)
- [Components given data](#components-given-data), without a query
- [Why did it fetch?](#why-did-it-fetch)

## Testing

TactiQL generates `src/graphql.testing.ts` next to your schema module. Its `mockClient()` is a urql
client that answers from an object shaped like your schema. The cache, optimistic updates and hooks
run as in your app.

### Test a screen

Take a component that starts a query:

```tsx
// src/Header.tsx
import { startQuery } from './graphql';

export function Header() {
  const { viewer } = startQuery();
  return <header>{`Hello, ${viewer.name}`}</header>;
}
```

Run `npx --no -- tactiql print --fixture Header` to print the smallest fixture it needs, and paste
that into the test:

```tsx
// src/Header.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { mockClient, type ClientFixture } from './graphql.testing';
import { Header } from './Header';

const fixture = { query: { viewer: { id: '1', name: 'Ada' } } } satisfies ClientFixture;
const { prelude } = await prerender(<Provider value={mockClient(fixture)}><Header /></Provider>);
export const html = await new Response(prelude).text(); // <header>Hello, Ada</header>
```

The printed fixture covers every query, mutation and subscription of the screen and the components
below it. It also shows the props the screen needs.

A component that starts a query without a `Provider` above it throws, naming `mockClient`.

### With Vitest

Add the Vite plugin to `vitest.config.ts`, or keep it in `vite.config.ts`:

```ts fragment
// vitest.config.ts
import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [tactiql()], test: { environment: 'happy-dom' } });
```

A test that calls `mock()` or starts a query must be in the tsconfig that TactiQL reads. Otherwise
the run fails with TACTIQL1265: add the test's folder to `include`.

Run tests on a development build. `mockClient()` throws when query documents were stripped for
persisted operations.

### Write a fixture

A fixture has up to three parts: `{ query, mutation, subscription }`. Write each field by its schema
name.

| To answer | Write |
| --- | --- |
| Any arguments | A plain value: `viewer: { id: '1', name: 'Ada' }` |
| By argument | A function: `` todo: ({ id }) => ({ id, text: `Todo ${id}` }) `` |
| A page of a feed | A function of the cursor: `todoPages: ({ first, after }) => ...` |
| An interface or union | An object with its `__typename` |
| A GraphQL error | A function that throws |
| A failed request | `throw mockClient.networkError()` in a function |
| A request still on its way | A function that returns a promise |
| A subscription | An async generator that yields one value per event |

The component gets exactly what its query selects. If the fixture lacks a selected field, the test
fails and names it: ``the fixture for TodoPageQuery has no `todo.comments[0].body` ``. To test that
failure itself, pass `mockClient(fixture, { onFixtureError: (error) => ... })`.

If you keep a fixture in a variable, wrap it in `defineFixture({ ... })` or add
`satisfies ClientFixture`. Otherwise TypeScript widens `'OPEN'` to `string` and reports a type error.

To test with the [normalized cache](cache.md#opting-in-to-the-normalized-cache), pass
`{ exchanges: [normalizedCache({ ...graphcache })] }` as the second argument.

### Mutations

After a mutation, your app may [ask a list again](cache.md#what-a-mutation-asks-again). The fixture
has to answer with the changed list, as a server would. If it answers with the old one, the new row
disappears. Keep one list and let the mutation change it:

```ts
// src/todoFixture.ts
import type { Status } from './graphql';
import { defineFixture } from './graphql.testing';

const todos = [{ id: 't1', text: 'Write', status: 'OPEN' as Status }];
// One list behind every field: the mutation changes it, so the refetch it causes reads the change.
export const fixture = defineFixture({
  query: { todos: () => todos },
  mutation: {
    addTodo: ({ text }) => {
      const todo = { id: `t${todos.length + 1}`, text, status: 'OPEN' as Status };
      todos.unshift(todo);
      return todo;
    },
  },
});
```

### Subscriptions

The test decides when each event arrives. Here a comment is added to a list with
[`insert`](subscriptions.md#a-subscriptions-events-in-a-list), and the log shows that no query was
sent for it:

```tsx
// src/TodoThread.tsx
import { startQuery, startSubscription, type Todo } from './graphql';

function Comments({ todo }: { todo: Todo }) {
  const subscription = startSubscription();
  subscription.commentAdded({ todo: todo.id }, { insert: { into: todo.comments({ first: 50 }), at: 'end' } });
  return <ul>{todo.comments({ first: 50 }).map((comment) => <li key={comment.id}>{comment.body} ({comment.author.name})</li>)}</ul>;
}

export function TodoThread({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? <Comments todo={todo} /> : <p>Not found</p>;
}

// src/TodoThread.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { requestLog } from '@tactiql/runtime/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { defineFixture, mockClient } from './graphql.testing';
import { TodoThread } from './TodoThread';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const added: { id: string; body: string; author: { id: string; name: string } }[] = [];
let wake = () => {};
const fixture = defineFixture({
  query: { todo: ({ id }) => ({ id, comments: [{ id: 'c1', body: 'first', author: { id: 'u2', name: 'Ada' } }] }) },
  subscription: {
    // One event per push: the stream waits between them.
    commentAdded: async function* () {
      for (;;) {
        while (added.length) yield added.shift()!;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  },
});

it('shows each comment as it is added, and asks nothing', async () => {
  const client = mockClient(fixture);
  const log = requestLog(client);
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><TodoThread id="t1" /></Provider>));
  await vi.waitFor(() => expect(container.textContent).toBe('first (Ada)'));
  added.push({ id: 'c9', body: 'live', author: { id: 'u3', name: 'Bo' } });
  await act(async () => wake());
  await vi.waitFor(() => expect(container.textContent).toBe('first (Ada)live (Bo)'));
  expect(log.sent.filter((line) => line.startsWith('query'))).toHaveLength(1);
  await act(async () => root.unmount());
});
```

An event can also be a function of the subscription's arguments, `yield ({ listId }) => ({ ... })`.
Throwing from the generator is an error of the subscription and ends it.

With Graphcache, the last event is delivered a second time when the subscription ends, as urql does.
Write its `updates` function so that running twice does no harm.

### Pending requests

Return a promise to hold an answer until the test lets it go:

```tsx
// src/OpenTodos.tsx
import { isRefreshing, refetch, startQuery } from './graphql';

export function OpenTodos() {
  const query = startQuery();
  const todos = query.todos({ limit: 5 });
  return (
    <section style={{ opacity: isRefreshing(query) ? 0.6 : 1 }}>
      <button onClick={() => void refetch(query)}>Refresh</button>
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}

// src/OpenTodos.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { defineFixture, mockClient } from './graphql.testing';
import { OpenTodos } from './OpenTodos';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const todos = [{ id: 't1', text: 'Write' }];
let hold = false;
let answer = () => {};
const fixture = defineFixture({
  // While `hold` is set, the answer waits for the test.
  query: { todos: () => (hold ? new Promise<typeof todos>((resolve) => (answer = () => resolve(todos))) : todos) },
});

it('dims the list while it is asked again, until the answer is in', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={mockClient(fixture)}><OpenTodos /></Provider>));
  await vi.waitFor(() => expect(container.textContent).toBe('RefreshWrite'));
  const list = () => container.querySelector('section')!;
  hold = true;
  await act(async () => container.querySelector('button')!.click());
  await vi.waitFor(() => expect(list().style.opacity).toBe('0.6'));
  await act(async () => answer());
  await vi.waitFor(() => expect(list().style.opacity).toBe('1'));
  await act(async () => root.unmount());
});
```

### Server components and actions

Let `getApi()` return `connect(mockClient(...))`. With Vitest, mock the module that exports it:

```tsx
// src/api.ts
import { cache } from 'react';
import { connect } from './graphql';

export const getApi = cache(() => connect({ url: 'http://localhost:4000/graphql' }));

// src/SearchPage.tsx
import { getApi } from './api';
import { defineQuery } from './graphql';

const search = defineQuery((query, text: string) => query.search({ text }));

export async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = '' } = await searchParams;
  const results = await getApi().fetch(search, q);
  return <ul>{results.map((result) => <li key={result.id}>{result.__typename === 'User' ? result.name : result.text}</li>)}</ul>;
}

// src/actions.ts
'use server';
import { getApi } from './api';

export async function toggleOnServer(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}

// src/search.test.tsx
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { toggleOnServer } from './actions';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { SearchPage } from './SearchPage';

let api = connect(mockClient({}));
vi.mock('./api', () => ({ getApi: () => api }));

it('renders the results for the query in the URL', async () => {
  const texts: string[] = [];
  api = connect(mockClient({ query: { search: ({ text }) => (texts.push(text), [{ __typename: 'User', id: 'u1', name: 'Ada' }]) } }));
  const html = renderToString(await SearchPage({ searchParams: Promise.resolve({ q: 'ad' }) }));
  expect(texts).toEqual(['ad']);
  expect(html).toBe('<ul><li>Ada</li></ul>');
});

it('toggles the todo it is given', async () => {
  api = connect(mockClient({ mutation: { toggleTodo: ({ id }) => ({ id, text: 'Write tests', status: 'DONE', author: { id: 'u1' } }) } }));
  expect(await toggleOnServer('t1')).toEqual({ __typename: 'Todo', id: 't1', status: 'DONE' });
});
```

For a page with `<Hydrate>`, use one mock client for the api and for a `Provider` above the page:

```tsx
// src/TodoPage.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from './api';
import { todoById } from './todoQueries';
import { TodoStatus } from './TodoStatus';

export async function TodoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = getApi();
  const todo = await api.fetch(todoById, id);
  if (!todo) return <p>Not found</p>;
  return <Hydrate api={api}><h1>{todo.text}</h1><TodoStatus id={id} /></Hydrate>;
}

// src/TodoStatus.tsx
'use client';
import { startQuery } from './graphql';

export function TodoStatus({ id }: { id: string }) {
  return <span id="status">{startQuery().todo({ id })?.status}</span>;
}

// src/TodoPage.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { expect, it, vi } from 'vitest';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { TodoPage } from './TodoPage';

let api = connect(mockClient({}));
vi.mock('./api', () => ({ getApi: () => api }));

it('renders the todo page', async () => {
  const client = mockClient({ query: { todo: ({ id }) => ({ id, text: 'Write tests', status: 'OPEN' }) } });
  api = connect(client);
  const page = await TodoPage({ params: Promise.resolve({ id: 't1' }) });
  const { prelude } = await prerender(<Provider value={client}>{page}</Provider>);
  expect(await new Response(prelude).text()).toContain('<span id="status">OPEN</span>');
});
```

[`examples/next/test`](../../examples/next/test) has more: a server action, an optimistic mutation in
a client component, and a feed.

### What a test reads

A test's reads do not change what your app fetches. If a test reads a field of an app query that the
app itself does not read, that is TACTIQL1320:

```ts error TACTIQL1320
// src/todoQueries.ts
import { Client, cacheExchange, fetchExchange } from 'urql';
import { connect, defineQuery } from './graphql';

export const api = connect(new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] }));
export const todoById = defineQuery((query, id: string) => query.todo({ id }));
export const todoText = async (id: string) => (await api.fetch(todoById, id))?.text;

// src/todoStatus.test.ts
import { api, todoById } from './todoQueries';

const todo = await api.fetch(todoById, '1');
export const status = todo?.status; // TACTIQL1320: no app module reads status
```

Read the field in the app where it is shown, or start a query of its own in the test:

```ts
// src/todoQueries.ts
import { Client, cacheExchange, fetchExchange } from 'urql';
import { connect, defineQuery } from './graphql';

export const api = connect(new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] }));
export const todoById = defineQuery((query, id: string) => query.todo({ id }));
/** What the app shows of a todo: its text. */
export const todoText = async (id: string) => (await api.fetch(todoById, id))?.text;

// src/todoQueries.test.ts
import { api, todoById } from './todoQueries';

const todo = await api.fetch(todoById, '1');
export const text = todo?.text; // the app reads text: it is in the document
export const status = await api.query((query) => query.todo({ id: '1' })?.status); // the test's own query
```

Queries that only tests start are left out of the persisted manifest. The config's
[`tests`](configuration.md#every-option) globs say which files are tests.

### Components given data

To render a component that takes data as a prop, make the data with `mock<T>()`. Give only the
fields the component reads:

```tsx
// src/TodoCard.tsx
import type { Todo } from './graphql';

export function TodoCard({ todo }: { todo: Todo }) {
  return <article><h2>{todo.text}</h2>{todo.comments({ first: 2 }).map((comment) => <p key={comment.id}>{comment.body}</p>)}</article>;
}
```

```tsx
// src/TodoCard.test.tsx
import { mock } from '@tactiql/runtime/testing';
import { renderToString } from 'react-dom/server';
import type { Todo } from './graphql';
import { TodoCard } from './TodoCard';

const todo = mock<Todo>({ text: 'Write tests', comments: ({ first }) => [{ id: 'c1', body: `first ${first}` }] });
export const html = renderToString(<TodoCard todo={todo} />); // <article><h2>Write tests</h2><p>first 2</p></article>
```

- `npx --no -- tactiql print --fixture TodoCard` prints that call. For an interface or union, choose
  the type with `--type User`.
- Reading a field you left out throws and names it.
- Without `mock()`, a plain object works only for components that read no field with arguments
  (TACTIQL1110).
- If a custom scalar is an object, name its fields: `mock(data, { scalars: ['price'] })`.

**Live queries.** For a component that takes [a live query's](definitions.md#queries-as-signals) data
as a prop, put the mock in a signal: `signal(mock<Todo>({ text: 'Write tests' }))`. For one that reads
the live query itself, use `mockLive()` from `@tactiql/runtime/testing`:

```ts fragment
mockLive(current, mock<Todo>({ text: 'Write tests' }));
mockLive(current, mock<Todo>({ text: 'Write tests' }), { loading: true }); // or { error }
mockLive(dashboard, { todo: mock<Todo>({ text: 'text' }), me: mock<User>({ name: 'name' }) });
```

No request is sent. The mock is undone when the test ends, by `restoreLive()`, or by the function
that `mockLive()` returns. Called outside a test, as in `beforeAll`, it stays until you undo it.

### Why did it fetch?

`requestLog(client)` records every operation your app starts on a client and the reason for it. It
works with a real client too, so you can use it in the running app.

```ts
// src/whyFetched.test.ts
import { requestLog } from '@tactiql/runtime/testing';
import { connect, defineQuery, type Status } from './graphql';
import { defineFixture, mockClient } from './graphql.testing';

const openTodos = defineQuery((query) => query.todos({ limit: 10 }));
const todos = [{ id: 't1', text: 'Write', status: 'OPEN' as Status }];
const fixture = defineFixture({
  query: { todos: () => todos },
  mutation: { deleteTodo: ({ id }) => todos.splice(todos.findIndex((todo) => todo.id === id), 1).length > 0 },
});

/** Deletes the todo a watched query shows; why each operation went to the network. */
export async function whyFetched() {
  const client = mockClient(fixture);
  const api = connect(client);
  const log = requestLog(client);
  const shown: number[] = [];
  let changed = () => {};
  const next = () => new Promise<void>((resolve) => (changed = resolve));
  const stop = api.watch(openTodos, (state) => {
    if (state.data) shown.push(state.data.length);
    changed();
  });
  while (shown.at(-1) !== 1) await next();
  // deleteTodo returns a Boolean: refetch names the type it changed.
  await api.mutation.deleteTodo({ id: 't1' }, { refetch: ['Todo'] });
  while (shown.at(-1) !== 0) await next();
  stop();
  return log.sent;
}
```

```text
$ log whyFetched
query whyFetched_openTodosQuery (call)
mutation deleteTodo (call)
query whyFetched_openTodosQuery (mutation: deleteTodo) after 2
```

Read the last line as: the query was asked again because of the mutation `deleteTodo`, which is
entry 2 of the log.

| | |
| --- | --- |
| `log.sent` | Lines for the operations that went to the network. Use this in assertions |
| `log.lines` | Lines for all of them. A line ends in `[cache]`, `[cancelled]` or `[superseded]` when its answer did not come from the network or was not shown |
| `log.clear()` | Forgets the entries so far. Numbering starts at 1 again |
| `log.stop()` | Stops listening |
| `requestLog(client, console.log)` | Prints each line as it happens |

Find the reason in the table to see what to change:

| Reason | What started it | What to change |
| --- | --- | --- |
| `mount` | A component, hook, live query or subscription mounted | Move the query to a parent that stays mounted, or use `keepPrevious` |
| `arguments` | Its variables changed. `cause.variables` names them | Keep arguments stable: no new object or `Date.now()` on each render |
| `directives` | `api.setDirectives()` changed a value the operation is sent with | Nothing: its results were for the old value |
| `client` | The client of `connect(signal)` changed, as on sign-in | Nothing. `api.preload` on sign-in starts it sooner |
| `call` | Your code called `api.fetch`, `api.query`, `api.preload`, `api.watch`, `api.subscription` or a mutation | Call it less often, or read the data from a query that has it |
| `refetch` | `refetch()`, a boundary's retry, or `pollInterval` | Remove the call, or poll less often |
| `part` | The retry of a [`<Later>`](later.md#a-slow-part-of-a-page) part that failed | Find why the part fails. Its fallback has the error |
| `mutation` | A mutation's result. `cause.rule` says which [cache rule](cache.md#what-a-mutation-asks-again) applied, such as `list of Todo` | Return the fields the query shows, or narrow the `refetch` option |
| `subscription` | The `refetch` option of a subscription | Narrow that option |
| `page` | `loadMore()` or `loadPrevious()` | Load fewer or larger pages |
| `consistency` | A feed asked for a page again so that its pages fit together | Update items in place instead of asking the list again. Page by cursor where rows are removed |
| `stale` | Shown data was older than a mutation, came from `cache-and-network`, was restored from the server with `staleWhileRevalidate`, or was dropped by Graphcache | Use `cache-first` where cached data is good enough, and drop `staleWhileRevalidate` where the server's data is fresh enough |
| `cache` | urql's cache asked by itself, for a reason TactiQL cannot see | Check Graphcache's `updates` and `keys` |

**Entries as objects.** The log is an array of `{ id, kind, operation, variables, reason, cause?, after?,
outcome?, detail? }`. `outcome` is `network`, `cache`, `failed`, `cancelled` (nothing needed the
answer any more) or `superseded` (a newer answer was already shown). A mutation's entry lists in
`skipped` the queries it did not have to ask. The text in `detail` can change between versions.

**In production**, every operation carries its reason in `operation.context.tactiql`, without the
variables. A urql exchange can read it, for example to send it to your server's logs.

Under urql's document cache, a query that mounts where a screen left is answered with what that
screen showed (see [The cache](cache.md#coming-back-to-a-screen)). Its line ends in `[cache: kept]`, or
in `[cache: kept, 2 patches]` when later changes were applied to it.

---

Next: [Costs and data flow](costs.md) · [All guides](README.md)
