# Testing

Render your components in a test on a mock client that answers from a fixture. No server needed.

- [Test a screen](#test-a-screen), with [Vitest](#with-vitest)
- [Write a fixture](#write-a-fixture): arguments, errors, pending requests
- Test [mutations](#mutations), [subscriptions](#subscriptions), [refreshes](#pending-requests) and
  [server components](#server-components-and-actions)
- [Components given data](#components-given-data), without a query

To find out why your app sent a request, see [Why did it fetch?](debugging.md)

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

Install the test runner with `npm install -D vitest happy-dom` and [set it up](#with-vitest). Then run
`npx --no -- tactiql print --fixture Header` to print the smallest fixture the component needs, and
paste that into the test:

```tsx
// src/Header.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { expect, it } from 'vitest';
import { mockClient, type ClientFixture } from './graphql.testing';
import { Header } from './Header';

const fixture = { query: { viewer: { id: '1', name: 'Ada' } } } satisfies ClientFixture;

it('greets the viewer', async () => {
  const { prelude } = await prerender(<Provider value={mockClient(fixture)}><Header /></Provider>);
  expect(await new Response(prelude).text()).toBe('<header>Hello, Ada</header>');
});
```

React 19's `prerender` waits for the query and gives you the HTML.

To click and type, use React Testing Library:
`npm install -D @testing-library/react @testing-library/dom`. Put a boundary around the component,
because it suspends while the query loads. This tests the `SaveTodo` button of
[Mutations](mutations.md#pending-state-useaction):

```tsx fragment
// src/SaveTodo.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { mockClient } from './graphql.testing';
import { QueryRoot } from './QueryRoot';
import { SaveTodo } from './SaveTodo';

afterEach(cleanup);

it('saves the todo when clicked', async () => {
  const saved: string[] = [];
  const client = mockClient({
    mutation: { addTodo: ({ text }) => (saved.push(text), { id: 't1', text }) },
  });
  render(<Provider value={client}><QueryRoot><SaveTodo text="Write" /></QueryRoot></Provider>);
  fireEvent.click(await screen.findByText('Save'));
  await expect.poll(() => saved).toEqual(['Write']);
});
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
sent for it. `commentAdded(todo: ID!): Comment!` is not in the Todos schema:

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
import { QueryBoundary } from './graphql';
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
  await act(async () => root.render(<Provider value={client}><QueryBoundary fallback="Failed"><TodoThread id="t1" /></QueryBoundary></Provider>));
  await vi.waitFor(() => expect(container.textContent).toBe('first (Ada)'));
  added.push({ id: 'c9', body: 'live', author: { id: 'u3', name: 'Bo' } });
  await act(async () => wake());
  await vi.waitFor(() => expect(container.textContent).toBe('first (Ada)live (Bo)'));
  expect(log.sent.filter((line) => line.startsWith('query'))).toHaveLength(1);
  await act(async () => root.unmount());
});
```

An event can also be a function of the subscription's arguments, `yield ({ todo }) => ({ ... })`.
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
import { QueryBoundary } from './graphql';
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
  await act(async () => root.render(<Provider value={mockClient(fixture)}><QueryBoundary fallback="Failed"><OpenTodos /></QueryBoundary></Provider>));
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
import { defineQuery, type Api } from './graphql';

export const todoById = defineQuery((query, id: string) => query.todo({ id }));
export const todoText = async (api: Api, id: string) => (await api.fetch(todoById, id))?.text;

// src/todoStatus.test.ts
import { expect, it } from 'vitest';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { todoById } from './todoQueries';

it('loads the status', async () => {
  const api = connect(mockClient({ query: { todo: { id: '1', text: 'Write', status: 'OPEN' } } }));
  const todo = await api.fetch(todoById, '1');
  expect(todo?.status).toBe('OPEN'); // TACTIQL1320: no app module reads status
});
```

Read the field in the app where it is shown, or start a query of its own in the test:

```ts
// src/todoQueries.ts
import { defineQuery, type Api } from './graphql';

export const todoById = defineQuery((query, id: string) => query.todo({ id }));
/** What the app shows of a todo: its text. */
export const todoText = async (api: Api, id: string) => (await api.fetch(todoById, id))?.text;

// src/todoQueries.test.ts
import { expect, it } from 'vitest';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { todoText } from './todoQueries';

it('loads the text, and the status in a query of its own', async () => {
  const api = connect(mockClient({ query: { todo: { id: '1', text: 'Write', status: 'OPEN' } } }));
  expect(await todoText(api, '1')).toBe('Write');
  expect(await api.query((query) => query.todo({ id: '1' })?.status)).toBe('OPEN'); // the test's own query
});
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
import { expect, it } from 'vitest';
import type { Todo } from './graphql';
import { TodoCard } from './TodoCard';

it('shows the text and two comments', () => {
  const todo = mock<Todo>({ text: 'Write tests', comments: ({ first }) => [{ id: 'c1', body: `first ${first}` }] });
  expect(renderToString(<TodoCard todo={todo} />)).toBe('<article><h2>Write tests</h2><p>first 2</p></article>');
});
```

- `npx --no -- tactiql print --fixture TodoCard` prints that call. For an interface or union, choose
  the type with `--type User`.
- Reading a field you left out throws and names it.
- Without `mock()`, a plain object works only for components that read no field with arguments
  (TACTIQL1110).
- If a custom scalar is an object, name its fields: `mock(data, { scalars: ['price'] })`.

**Live queries.** For a component that takes [a live query's](signals.md) data
as a prop, put the mock in a signal: `signal(mock<Todo>({ text: 'Write tests' }))`. For one that reads
the live query itself, use `mockLive()` from `@tactiql/runtime/testing`:

```ts fragment
mockLive(current, mock<Todo>({ text: 'Write tests' }));
mockLive(current, mock<Todo>({ text: 'Write tests' }), { loading: true }); // or { error }
mockLive(dashboard, { todo: mock<Todo>({ text: 'text' }), me: mock<User>({ name: 'name' }) });
```

No request is sent. The mock is undone when the test ends, by `restoreLive()`, or by the function
that `mockLive()` returns. Called outside a test, as in `beforeAll`, it stays until you undo it.

---

Next: [Why did it fetch?](debugging.md) · [All guides](README.md)
