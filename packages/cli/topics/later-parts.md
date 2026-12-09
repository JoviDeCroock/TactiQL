# nogql agents later-parts: a part of a page that may come later

There is no `@defer`. The part that may come later is a component with its own query, both preloaded
together; a list that arrives in pieces is a feed (`startPages()`, `nogql agents pagination`).

## A header at once, a slow panel later

The header and the comments are two definitions. One function preloads both, so both requests go out at once,
before anything renders: on hover, on navigation, or in a router's loader. The page shows the header when its
answer is in; the comments, a component with its own query under `<Suspense>`, show their fallback until theirs
is. Without the preload the comments' request would start only once the header rendered (a waterfall).

```tsx
// src/pageQueries.ts
import { defineQuery, type Api } from './graphql';

/** The part shown at once: the todo's text. */
export const todoHeader = defineQuery((query, id: string) => query.todo({ id }));
/** The part that may come later: its comments, a query of its own. */
export const todoComments = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 20 }) ?? null);

/** Starts both requests together, before anything renders: on hover, on navigation, in a router's loader. */
export function preloadTodoPage(api: Api, id: string) {
  void api.preload(todoHeader, id);
  void api.preload(todoComments, id);
}

// src/TodoPage.tsx
import { Suspense } from 'react';
import { startQuery } from './graphql';
import { todoComments, todoHeader } from './pageQueries';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery(todoHeader, id);
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Suspense fallback={<p>Loading comments…</p>}>
        <Comments id={id} />
      </Suspense>
    </article>
  );
}

function Comments({ id }: { id: string }) {
  const comments = startQuery(todoComments, id) ?? [];
  return <ul>{comments.map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

// src/TodoPage.test.tsx
import { Provider } from '@nogql/runtime/react';
import { lineOf, requestLog } from '@nogql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';
import { preloadTodoPage } from './pageQueries';
import { TodoPage } from './TodoPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('sends both requests together and shows the header before the slow part', async () => {
  let answer = () => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const client = mockClient({
    query: {
      todo: ({ id }) => ({
        id, text: 'Write the compiler',
        // The slow part: its request is in flight until the test answers it.
        comments: async () => (await slow, [{ id: 'c1', body: 'Ship it' }]),
      }),
    },
  });
  const log = requestLog(client);
  preloadTodoPage(connect(client), 't1');
  // Both went out before either answered (each preload looks in the cache first: `cache` entries, no request).
  const requests = () => log.filter((entry) => entry.outcome !== 'cache');
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query pageQueries_todoHeaderQuery', undefined],
    ['query pageQueries_todoCommentsQuery', undefined],
  ]);

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><TodoPage id="t1" /></Suspense></Provider>));
  expect(container.textContent).toBe('Write the compilerLoading comments…');
  await act(async () => answer());
  expect(container.textContent).toBe('Write the compilerShip it');
  // The render asked for nothing more: the two preloads answered it.
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query pageQueries_todoHeaderQuery', 'network'],
    ['query pageQueries_todoCommentsQuery', 'network'],
  ]);
  await act(async () => root.unmount());
});
```

- The two queries are separate requests: a slow field slows only its own part. Put what may come later in
  its own definition, read by the component that shows it, and keep the fast part's definition free of it.
- In server components the same split is two `api.fetch` (or `api.preload`) calls, the slow one awaited in a
  server component inside `<Suspense>`, which streams in later (`nogql agents server-components`).
- Not built: `@defer` (one request whose answer arrives in parts) and `@stream`.
