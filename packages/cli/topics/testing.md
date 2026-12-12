# tactiql agents testing: tests of screens and components

Never write response JSON by hand: a document's aliases (`todo_ddac779b`) change with its arguments. Answer
by field names instead, with the generated `graphql.testing.ts` (`tactiql codegen` writes it) and
`@tactiql/runtime/testing`. Tests need a development build (documents kept): Vitest with `@tactiql/vite-plugin`.

## A screen: `mockClient()` and `print --fixture`

A screen is a component that starts queries (there or below it). `tactiql print --fixture TodoScreen` prints the
smallest fixture for every operation it and its children start, the mutations their handlers send included.
A field with arguments is a value (answers every argument) or a function of the arguments the request sends:
that is how a second page and a mutation are answered. A field function that throws is a GraphQL error at that
path; one that returns a promise is a request in flight (Suspense) until it settles.

```tsx
// src/TodoScreen.tsx
import { startMutation, startPages } from './graphql';

export function TodoScreen() {
  const mutation = startMutation();
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const rows = feed.pages.flatMap((page) => page.edges).map(({ node }) => (
    <li key={node.id} onClick={() => mutation.toggleTodo({ id: node.id })}>{`${node.text} ${node.status}`}</li>
  ));
  return <ul>{rows}{feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}</ul>;
}

// src/TodoScreen.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { requestLog } from '@tactiql/runtime/testing';
import { prerender } from 'react-dom/static';
import { expect, it } from 'vitest';
import { connect, type Status } from './graphql';
import { mockClient, type ClientFixture } from './graphql.testing';
import { TodoScreen } from './TodoScreen';

const todos = ['Write', 'Test', 'Ship'].map((text, i) => ({ id: `t${i}`, text, status: 'OPEN' as Status }));
// One list behind every field: a mutation changes what the next request reads.
const fixture = {
  query: {
    todoPages: ({ first, after }) => {
      const start = after ? todos.findIndex((todo) => todo.id === after) + 1 : 0;
      const page = todos.slice(start, start + first);
      return { edges: page.map((node) => ({ cursor: node.id, node })), pageInfo: { endCursor: page.at(-1)?.id ?? null, hasNextPage: start + first < todos.length } };
    },
  },
  mutation: {
    toggleTodo: ({ id }) => {
      const todo = todos.find((each) => each.id === id)!;
      todo.status = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
      return todo;
    },
  },
} satisfies ClientFixture;

it('renders the first page; the log says what each step sent', async () => {
  const client = mockClient(fixture);
  const log = requestLog(client);
  const { prelude } = await prerender(<Provider value={client}><TodoScreen /></Provider>);
  expect(await new Response(prelude).text()).toContain('Write OPEN');
  await connect(client).mutation.toggleTodo({ id: 't0' });
  expect(log.sent).toEqual([
    'page TodoScreen_feedPagesQuery (mount)',
    'mutation toggleTodo (call)',
  ]);
});
```

- A fixture in a variable is `defineFixture({ ... })` or `{ ... } satisfies ClientFixture` (a `const` alone widens `'OPEN'` to `string`).
- The data is exactly what the documents select: a fixture field the operation does not select is not in
  the answer; a selected field the fixture lacks fails the request, naming the path.
- Mutations run through the real cache and optimistic code: an `optimistic` value shows before the fixture's
  function resolves (return a promise you resolve later to see it).
- Without a Provider, a component that starts a query throws, naming the Provider and `mockClient`.

## Why each request was sent: `requestLog(client)`

Every entry is `{ id, kind, operation, reason, cause?, after?, outcome?, skipped? }`; `lineOf(entry)` is one
line. `log.sent`: the lines of what went to the network; `log.lines`: every entry, `[cache]`/`[cancelled]` marked.

| Reason | What started it |
| --- | --- |
| `mount` | a component, hook or live query mounted |
| `arguments` | its variables changed (`cause.variables`) |
| `call` | `api.fetch`, `api.query`, `api.preload`, a mutation |
| `mutation` | a mutation's answer (`cause.rule`: `list of Todo`, `link to Todo`, `reads Todo.comments`); the mutation's own entry lists in `skipped` the queries its result patched |
| `page`, `consistency` | `loadMore()` or `loadPrevious()` (`cause.direction` `'previous'`); a feed keeping its pages one list |
| `refetch`, `stale`, `client`, `subscription`, `cache` | `refetch()`/poll; older data; a `connect(signal)` switch; an event's `refetch`; urql's cache |

`tactiql print <mutation>` says before running anything which mounted queries a mutation patches and which it
asks again (`tactiql agents mutations`).

## A component given data: `mock<T>()`

`mock<Todo>({ ... })` from `@tactiql/runtime/testing` takes any part of a schema type; a field with arguments is a
value or a function of them. `tactiql print --fixture TodoCard` prints it. A list prop is `[mock<Todo>({ ... })]`
or `mock<Todo[]>([...])`. A plain object for a component that reads a field with arguments is TACTIQL1110.

```tsx
// src/TodoCard.tsx
import type { Todo } from './graphql';

export function TodoCard({ todo }: { todo: Todo }) {
  return <article><h2>{todo.text}</h2>{todo.comments({ first: 2 }).map((comment) => <p key={comment.id}>{comment.body}</p>)}</article>;
}

// src/TodoCard.test.tsx
import { mock } from '@tactiql/runtime/testing';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Todo } from './graphql';
import { TodoCard } from './TodoCard';

it('renders the comments it is given', () => {
  const todo = mock<Todo>({ text: 'Write tests', comments: ({ first }) => [{ id: 'c1', body: `first ${first}` }] });
  expect(renderToString(<TodoCard todo={todo} />)).toContain('first 2');
});
```

A component that reads a live query itself (`api.live()`): `mockLive(current, mock<Todo>({ ... }))` puts the
fixture in its `data` without a client, until the test ends. `print --fixture` prints that call too.

## Server components and server actions

A server component or action awaits `getApi()`: mock that module so it hands out `connect(mockClient(...))`.
Do not fake the api by its shape: compiled code calls `api.mutation(artifact, field, args)`, not
`api.mutation.field(args)`. A page with `<Hydrate>` renders the same way; a `mockClient()` in a Provider above
it restores what the page sent, as the tab's client does.

```tsx
// src/api.ts
import { cache } from 'react';
import { connect } from './graphql';

export const getApi = cache(() => connect({ url: 'http://localhost:4000/graphql' }));

// src/actions.ts
'use server';
import { getApi } from './api';

export async function toggleOnServer(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}

// src/actions.test.ts
import { expect, it, vi } from 'vitest';
import { toggleOnServer } from './actions';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';

let api = connect(mockClient({}));
vi.mock('./api', () => ({ getApi: () => api }));

it('toggles on the server', async () => {
  api = connect(mockClient({ mutation: { toggleTodo: ({ id }) => ({ id, text: 'x', status: 'DONE' }) } }));
  expect(await toggleOnServer('t1')).toEqual({ __typename: 'Todo', id: 't1', status: 'DONE' });
});
```

## Vitest setup

```ts
// vitest.config.ts
import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [tactiql()], test: { environment: 'happy-dom' } });
```

Tests are compiled like the app: data in them is a `mock()` fixture or comes from a `mockClient()` query, never
a plain object cast to a schema type. A test adds nothing to what the app fetches: in a module of the config's
`tests` (`*.test.*`, `test/`, `*.stories.*`, ...), reading a field the app's document lacks is TACTIQL1320. Read
it in the app, or start the test's own query (`api.query((query) => ...)`, left out of the manifest).

## What these tools cannot test

- A browser's hydration, streaming of the server's HTML pass, `router.refresh()` and navigation in a running
  Next.js app: test those end to end against `next start` (a browser driver); `next dev` over HTTP only.
- A production build with persisted operations only: `mockClient()` needs the documents and says so.
- A real server's ordering, authorization and errors: the fixture is the schema as you write it.
