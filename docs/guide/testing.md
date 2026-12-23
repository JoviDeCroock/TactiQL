# Testing and debugging

The fixture client, `requestLog`, components given data, and why a query fetched.

## Testing

A screen, a component that starts queries there or in the components it renders, is
rendered on a mock client. `mockClient()` from the generated `graphql.testing.ts` is a urql
client that answers each operation by reading its document over a fixture of the schema's
roots, written by field names: `{ query: { ... }, mutation: { ... }, subscription: { ... } }`.
`tactiql print --fixture Header` prints the smallest fixture for every operation the screen
starts and every one started below it (the mutations its handlers send included), as a
`const` to paste as it is:

```tsx
// src/Header.tsx
import { startQuery } from './graphql';

export function Header() {
  const { viewer } = startQuery();
  return <header>{`Hello, ${viewer.name}`}</header>;
}
```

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

- The printed fixture renders the screen as it is pasted. Each object has a key of its own,
  counted per type (`id: '1'`, `'2'`, ...), so a normalized cache (Graphcache) keeps them
  apart. A field the operations send arguments to as variables is a function of them, with a
  line above it showing how to answer per value (`// one answer for every id; per value:
  todo: ({ id }) => (id === '2' ? { ... } : null)`), and an argument the object has as a field
  (`id`) is its value. A feed's page field ends: the first page (the page function's default:
  `after = null`, `page = 1`) has the rows and says a next page exists (`hasNextPage: true`,
  `next: 2`), every later page has none (`({ after }) => (after != null ? { edges: [], ... } : { ... })`),
  so "load more" ends after one page. The test reads the page where the operation sends it
  (`input.skip`, `options?.skip` when the argument may be null) and compares it with the first
  page's value (`page !== 1`), and a count beside the rows (`totalItems`) is that one row. The first line renders the screen with the props it
  must be given (`<CharacterList filter={{}} />`), a line for each one that becomes a variable
  (`// filter: FilterCharacter; sent as $filter of CharacterList_feedPagesQuery`) or that has
  no value to write (`undefined as never`, which the test provides), and for a module-level
  `connect(client)` the screen's queries run on, how the test gives that client the fixture
  (`client.value = mockClient(fixture)` for a signal). Each example's
  `test/printed-fixture.test.tsx` pastes one and renders it.
- Written in the call, `mockClient({ ... })`, a fixture is checked as it is typed. Kept in a
  variable, it is written `defineFixture({ ... })` (from `graphql.testing.ts`) or
  `{ ... } satisfies ClientFixture`: a `const` alone widens `status: 'OPEN'` and
  `__typename: 'Todo'` to `string`, which no schema type takes, and the type error's first
  line says so (`… parameter of type '"in a const, write: const fixture = defineFixture({ ... })" | ClientFixture'`).
  With `defineFixture` a misspelled field is one short line at it (`Type '"OPEN"' is not
  assignable to type '"Todo has no field staus"'`), and either way the fixture stays one a
  test can change (`fixture.query.todo.text = 'Ship it'`).

- The data is exactly what the operation selects. A field the fixture has and the operation
  does not select is not in it, so reading it throws in development, as it would on a
  server's response. A field the operation selects and the fixture lacks fails the request,
  naming the operation, the path and the field (``the fixture for TodoPageQuery has no
  `todo.comments[0].body` ``), and fails the test where the fixture is first used, whatever the
  screen shows of the failed request (a part's fallback, a retry): the mock client throws it
  as an unhandled rejection, which Vitest reports with the test that was running. So does a
  value of the wrong shape. A test of that failure passes `onFixtureError`, which gets each
  such error in place of the rejection (the request still fails with it):
  `mockClient(fixture, { onFixtureError: (error) => ... })`.
- A field with arguments is a plain value, which answers every argument, or a function of
  the arguments each request sends: `todoPages: ({ first, after }) => ...` answers page one
  and every page `loadMore()` asks for; `toggleTodo: ({ id }) => ...` sees what a mutation
  sends. They are the arguments a server's resolver gets: an argument the document leaves out
  (or gives a variable that was not sent) has the schema's default, and an input object its
  fields' defaults. A value of an interface or union says its `__typename`; elsewhere the schema gives it.
- A field function that throws is a GraphQL error at that path, nulling up to the nearest
  nullable field as a server does (the first load's error, or partial data with
  `errorsOf()`). One that returns a promise is a request in flight (Suspense) until it
  settles. `throw mockClient.networkError()` fails the whole request. A subscription field
  is an async iterable, one result per event: `todoAdded: async function* () { yield {...} }`.
  An event may be a function of the subscription's arguments, as `tactiql print --fixture` prints
  it for a field that takes some: `yield ({ listId }) => ({ ... })`.
  One that throws, at once or between events, is an error at that field and ends it; when
  its events end, so does the subscription (`for await` finishes); when the subscription
  ends first, its iterator is closed (`return()`), also while it waits for an event.
  As urql does when a server ends a subscription, the last event is handed out once more as
  the end: under Graphcache, the subscription's `updates` function runs twice for that event,
  also when it is the only one, so write it to change nothing the second time.
- Mutations go through the real cache and the real optimistic code: urql's document cache
  by default, Graphcache with `mockClient(fixture, { exchanges: [normalizedCache({ ...graphcache })] })`
  (`normalizedCache` from `@tactiql/runtime/graphcache`).
  React and Preact screens, server rendering and `connect(client)` (`fetch`, `query`,
  `live`, `mutation`) run on it unchanged. Documents must be kept: with persisted operations
  only (a production build), it throws saying tests need a development build.
- `requestLog(client)` ([Why did it fetch?](#why-did-it-fetch)) on it lists what a click
  sends and why: the mutation, then what the cache asks again
  (`query TodoQuery (mutation: toggleTodo) after 1`); count requests by `outcome: 'network'`.
- The fixture answers what a mutation asks again too (its refetch, the list an `insert` went
  into), so it models the server: a fixture whose list stays as it was answers that refetch
  without the mutation, and the screen loses the optimistic row once the mutation settles.
  Keep one list behind every field and let the mutation's field change it:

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

A subscription's events come from the fixture's async iterable, so a test sends each when it
likes. An event that goes into a list
([`insert`](mutations.md#a-subscriptions-events-in-a-list-insert-and-remove)) shows there,
with what the list's rows read, and `requestLog` shows nothing asked for it:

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

A fixture field that returns a promise is a request in flight until it settles, so a test can
hold the answer of a refresh: `isRefreshing` is `true` until the test lets it go.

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

A server component that awaits `getApi().fetch(definition, arg)`, or a server action that
sends a mutation through it, is tested with `getApi()` handing out `connect(mockClient(...))`.
With Vitest, mock the module that exports it:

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

A page with `<Hydrate api={api}>` renders the same way: `connect(mockClient(...))` sends what
it fetched, as `connect(options)` does, and a `mockClient()` in a Provider above the page
restores it as the tab's client would, asking its own fixture only for the rest. With one
fixture, one client does both:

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

A component that starts a query, a feed or a mutation with no Provider above it throws
`tactiql: startPages() needs a urql client, ...`, naming the Provider and `mockClient`.
`examples/next/test` has these tests: a server page, a page with `<Hydrate>`, a server action,
a live client component with an optimistic mutation, a feed.

### What a test reads

A test reads what the app fetches, and adds nothing to it. A module the config's `tests`
globs match (that only tests import) can render the app's components and call its
definitions as any module can, but its reads of an operation the app starts are not part of
that operation: the document the app sends, and the persisted manifest, are what the app's
own modules read. Each read is checked against that document instead. One of a field the app
does not fetch is TACTIQL1320 at the read: read it in the app where the data is shown, or start
a query in the test, whose document is the test's own.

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

An operation only tests start compiles as any other, and is left out of the manifest
(`tactiql check`: `5 operation(s) OK (3 operations only tests use, not in the manifest)`;
`test: true` in `--json`). `tactiql print` lists a test's reads it leaves out
(`# leaves out ... from test/App.test.tsx`), and `tactiql why` at a test's read says whether
the app fetches it. A read the compiler could not see fails at run time in development, and
under a test runner the error says the same.

### Components given data

A component that receives data can be rendered with a fixture: `mock<T>()` from
`@tactiql/runtime/testing` takes any part of a schema type. Data made in the code selects
nothing, so the compiler lets it reach the component. A field with arguments is written
by its name, as a value or a function of the arguments the component passes (in
development builds, where tests run); the compiled read of its response key
(`comments_253c1bf9`) is answered from it. Reading a field the fixture lacks throws, naming
it. `tactiql print --fixture TodoCard` prints the smallest fixture the component and its
children read, to paste as the prop it is printed for: a placeholder of its type for each
field, and a list of one for a list prop (`[mock<Todo>({ ... })]`, or `mock<Todo[]>([{ ... }])`:
both compile in a test that is part of the TypeScript project). A fixture selects nothing
however the test builds it: in a list (also spread), a `const`, a conditional, a signal, an
object spread as props, or returned by a helper of the test (`makeTodo('x')`, also
`Array.from({ length: 3 }, () => makeTodo())`). What a callback written
in the component reads (`onSelect={(todo) => todo.author.name}`) is part of the data it is
called with. A custom scalar gets a value of the type `scalars` configures it as: an object
literal with a value for each member it must have, `new Date()`, `new URL(...)`, an empty
`Map` or `Set`. Its value is not schema data: the fixture lists such fields in
`mock(data, { scalars: ['price'] })`, which hands them out as they are given. A type the
compiler cannot make a value of (a class of your own) is printed as `undefined as never`,
and a `// needs a value` line names the field. A value of an interface or union is printed
as one of its object types, the first one the component narrows to (also when a child it
hands the narrowed value to reads that type's fields), with that type's fields; a comment
names the others, and `--type User` prints that one instead.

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

A plain object passed to a component that reads a field with arguments cannot answer that
read, and is an error (TACTIQL1110); one that reads none may be a plain object.

A component that takes the signal of a [live query](definitions.md#queries-as-signals)'s data as a prop
(`<TodoView data={todo.data} />`, typed `ReadonlySignal<Todo | null | undefined>`) is
rendered with a fixture in a signal: `<TodoView data={signal(mock<Todo>({ text: 'Write
tests' }))} />` (`tactiql print --fixture` prints it in a signal). For a component that reads
the live query itself, `mockLive(current, mock<Todo>({ text: 'Write tests' }))` of
`@tactiql/runtime/testing` puts the fixture in its `data` (`loading` false; a third argument
`{ loading, error }` sets those) without a client, and nothing is requested until it is
undone: by the function it returns, `restoreLive()`, or when the test that called it
finishes (in Vitest with its hooks imported or as globals; in Jest, after each test).
Called outside a test (a `beforeAll`), it lasts until undone. `tactiql print --fixture TodoTitle`
prints that call, with what the component and the children it hands the data to read, and
what the components it renders read of the same live query themselves (the header names
them). A definition that returns an object gets a mock of each member:
`mockLive(dashboard, { todo: mock<Todo>({ text: 'text' }), me: mock<User>({ name: 'name' }) })`.

### With Vitest

Add the Vite plugin to `vitest.config.ts` (or keep it in `vite.config.ts`, which Vitest
reads). Tests run in a Vite dev server, so the argument check (`verify`) is on and documents
are kept; pass `verify: true` only when tests run compiled output of another build. Vitest's
module cache (`fsModuleCache`, on by default) needs no setting: the plugin makes the compiled
output part of each module's key, so editing a reader (or a type it imports) changes the
cached definition too, and `vitest --watch` reruns the tests of every module whose output a
change alters.

```ts fragment
// vitest.config.ts
import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [tactiql()], test: { environment: 'happy-dom' } });
```

A test that calls `mock()` or starts a query itself must be in the tsconfig the compiler
reads (`tsconfig.json`, or the config's `tsconfig`): the compiler compiles only the files of
that tsconfig's `include`, and fails the run with TACTIQL1265 at the import of such a name
from a file outside it. Add the test's folder to that `include`. A setup file that only
imports the fixture client, a provider or types needs nothing.

### Why did it fetch?

Every operation tactiql starts carries, in production builds too, why it was started:
`operation.context.tactiql` is `{ id, reason, cause?, after? }`, a small object without the
variables. An exchange can read it, for example to send it as a header for the server's
logs. `after` is the `id` of the operation whose answer caused this one.

`requestLog(client)` from `@tactiql/runtime/testing` collects them: every operation started
on the client from then on, by hooks, feeds, live queries and `api.*`, and also what urql's
cache asks again by itself. Each entry is `{ id, kind, operation, variables, reason, cause?,
after?, outcome?, detail? }`, where:

- `kind` is `query`, `page`, `mutation` or `subscription`;
- `operation` is the operation's name; for a mutation it is the field, as the code calls
  it;
- `id` counts from 1 in this log, and from 1 again after `clear()`, so a step of a test that
  clears the log first reads `after 1`; `after` refers to an entry of this log (none when
  that one came before the log started, or `clear()` removed it);
- `detail` is free text that may change between versions.

An entry means tactiql started an operation, not that an HTTP request was sent. A cache may
answer it, and a component that suspends starts its operation again as the render starts
over. `outcome` is `network`, `cache` (an answer the cache gave, at once too, tactiql's own
read of the cache, and data a server's render sent: what `<Hydrate>` restores and what a streamed
part's script brings, `detail` `sent by the server's render`, since this tab sent nothing for it, also when the rest of that response comes after a newer answer and is dropped) or `failed` (no data, with errors or without: the call failed) once its
answer arrives, `cancelled` when urql let go of it, or of every request of its query and
variables, before any answer (a request it sent was aborted; an exchange that sends it on
regardless turns it into `network` once the answer comes), and `superseded` when it went to the network and its answer came after the
answer to a later request of the same query and variables: `afterCacheExchange()` dropped it, and it
showed nowhere. `log.sent` is what a test asks: the lines (`lineOf`) of the entries that went
to the network (a superseded one too, and a subscription from the moment it is sent, with an
event or not), in order, what the cache answered and what urql let go of left out. With `afterCacheExchange()` on the client (`connect(options)` puts it there)
the log hears what the cache forwards and which request each network answer answers: every
request the server sees has an entry in `log.sent` and every entry there is one (an
operation sent again under an entry answered already, a hook subscribing again after a
mutation emptied the cache, gets an entry of its own, `detail` `sent again`). Each line names its reason (`query TodoQuery (call)`, `query TodoQuery (call: preload)` for
`api.preload`, `mutation toggleTodo (call)`).
`log.lines` gives every entry as one line in a stable form, with `[cache]`,
`[cancelled]` or `[superseded]` at the end of one that was no request, or whose answer did not show (both are properties: `log.lines()` throws);
`log.clear()` forgets the entries so far (the next one is `id` 1), and `log.stop()` stops listening.
`requestLog(client, console.log)` prints each line instead of keeping it.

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

| Reason | What started it (`cause.name`) | What to change |
| --- | --- | --- |
| `mount` | A component, hook or live query mounted (the operation), a component's `startSubscription()` too | Lift the query to a parent that stays mounted, or use `keepPrevious` |
| `arguments` | Its variables changed (`cause.variables` names them) | Keep the arguments stable: avoid a new object or `Date.now()` on each render |
| `directives` | `api.setDirectives()` changed the values of the config's operation directives it is sent with: a component, live query or `api.watch` asks again (the operation; from a component, `cause.variables` names the directive variables that changed) | Nothing to fix: its results were for the old values. Setting the same values again asks nothing |
| `client` | The client of a `connect(signal)` changed (sign-in, another account): a live query or `api.watch` asks the new one (the operation) | Nothing: a new session has none of the last one's data; `api.preload` on sign-in starts it sooner |
| `call` | The code called it: `api.fetch`, `api.query`, `api.preload`, `api.watch` (a watch started again too), a mutation or `api.subscription` | Call it less often, or read the data from a query that has it |
| `refetch` | `refetch()`, a boundary's retry or `pollInterval` (`refetch`, `retry`, `poll`) | Remove the call, or use a longer `pollInterval` |
| `part` | A `<Later>`'s retry asked the part that failed alone, by its object's key (the part's label; the operation is `<label>_retry`) | Find why the part fails: its fallback shows the error |
| `mutation` | A mutation's answer: its `refetch` option, the lists it changed, or the cache asking for the types it returned (the mutation; `cause.types` when the cache asked, and `cause.rule` why, in `tactiql print`'s words: `list of Ticket`, `link to Ticket from Notification`, `reads Ticket.timeline(first:)`, `list of Ticket (Ticket.title is not in stableUnder)` for a feed or a query whose `stableUnder` does not name what changed, `refetch: ['Ticket'] names Ticket`, `it can hold Ticket` where the cache asked by type alone, `an event said otherwise of Ticket.title` where a subscription's event that came while it ran differs from its answer). The mutation's entry lists in `skipped` the mounted queries the cache would have asked and its result patched in full (`rule: 'patched'`), those its `refetch` left alone (`refetch: false`, [Lists](mutations.md#lists-remove-and-insert)), and those of a type the result can hold but this answer names none of (`the result names no Member`). An ask for a screen a Suspense boundary or `<Activity mode="hidden">` hid when the answer came goes out when the screen shows again, with this reason and `detail` `kept back while its screen was hidden, sent when it showed again` | Narrow its `refetch` option, or return the changed fields so that the cache updates them |
| `subscription` | A subscription event's `refetch` option (the subscription) | Narrow that option |
| `page` | `loadMore()`, or `loadPrevious()` of a `{ previous }` feed (the feed; `cause.param` is the page parameter, `cause.direction` is `'previous'` for an earlier page, printed `page (page: previous)`) | Load fewer pages, or larger ones |
| `consistency` | A feed asked for a page again so its pages stay one list (`cause.rule`: `page one changed`, `next parameter changed`, `order`, `overlap`, or `removed`: `loadMore()` of a feed paged by offsets after a removal that kept its loaded pages) | Keep page one's items stable, for example with a mutation that updates fields instead of the list; page by cursors where rows are removed |
| `stale` | Data older than an optimistic patch, `cache-and-network` asking the network after the cache answered, an answer Graphcache lost to a mutation asked again, a query Graphcache asked again and dropped, or urql's `ssrExchange` (`staleWhileRevalidate`) refreshing data the server rendered (`patch`, `cache-and-network`, `empty`, `dropped`, `restored`) | Use `cache-first` where data shown from the cache is fine; for `empty`, avoid sending the query while a mutation runs; for `dropped`, select in the other query what this one reads of the object; drop `staleWhileRevalidate` where the server's data is fresh enough |
| `cache` | urql's cache asked again by itself, and tactiql cannot tell which answer made it ask | Look at the cache: Graphcache's `updates`, `keys` and schema, or the document cache's types |

Under urql's document cache, a query that mounts where a screen left is answered with what that
screen showed (see [The cache](mutations.md#the-cache)): its entry's outcome is `cache`, and its
line ends in `[cache: kept]`, or in `[cache: kept, 2 patches]` when patches confirmed since the
screen left lie over it.

---

Next: [Costs and data flow](costs.md) · [All guides](README.md)
