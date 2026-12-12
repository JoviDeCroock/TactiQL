# tactiql agents later-parts: a part of a page that may come later

One request, its answer in parts: what the components inside `<Later>` read comes after the rest
(`@defer`), when the server answers `@defer` (its schema declares the directive, or the config says
`later: 'defer'`). Without that, the part that may come later is a component with its own query, both
preloaded together; a list that arrives in pieces is a feed (`startPages()`, `tactiql agents pagination`).
`startQuery(todo)` in a component reads its object again by its key, its own request: `tactiql agents again`.

## One request, the slow part later: `<Later>`

`<Later>` is a `QueryBoundary` whose children's data may arrive after the rest (the same `pending` and
`fallback(error, retry)`). The fragment of each component inside it is spread with `@defer`: the header shows
with the first part, the comments when theirs arrives. The types do not change: `Comments` takes `Todo`.

```tsx
// src/TodoPage.tsx
import { Later, startQuery, type Todo } from './graphql';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Later pending={<p>Loading comments…</p>} fallback={(error, retry) => <button onClick={retry}>Try again</button>}>
        <Comments todo={todo} />
      </Later>
    </article>
  );
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
```

```graphql
query TodoPageQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id text ...TodoPage_Comments_todo @defer(label: "TodoPage_Comments") }
}
fragment TodoPage_Comments_todo on Todo { comments_eff763b6: comments(first: 20) { body id } id }
```

- Read the slow fields in a component inside `<Later>`, given the object: a read written inside it in the
  parent (`{todo.comments().length}`) runs before the part arrives (TACTIQL1344).
- A field also read outside `<Later>` comes with the first part, as do key fields and what `startQuery(todo)` asks by.
  A component all of whose fields do is spread without `@defer` (`tactiql print`, `tactiql why`); if none is left, TACTIQL1345.
- `<Later>` works in a feed's rows (each page's request has the part) and around `api.live()` data; around a mutation's
  or subscription's result it is TACTIQL1346. A tag picked at run time (`open ? A : B`) is a part per component it may be.
- A schema without `directive @defer` makes `<Later>` TACTIQL1347: say `later: 'defer'` in the config if the
  server answers it anyway, or use the recipe below.

## A header at once, a slow panel later

For a server without `@defer`, or a part another request should fetch. The header runs the todo's definition (the details panel runs it too); the comments are a definition of their
own. One function preloads both, so both requests go out at once,
before anything renders: on hover, on navigation, or in a router's loader. The page shows the header when its
answer is in; the comments, a component with its own query under `<Suspense>`, show their fallback until theirs
is. Without the preload the comments' request would start only once the header rendered (a waterfall).

```tsx
// src/details.ts
import { defineQuery } from './graphql';

/** One todo by id: the details panel and a page's header read it, a hover preloads it. */
export const todoDetails = defineQuery((query, id: string) => query.todo({ id }));

// src/pageQueries.ts
import { todoDetails } from './details';
import { defineQuery, type Api } from './graphql';

/** The part that may come later: the todo's comments, a query of its own. */
export const todoComments = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 20 }) ?? null);

/** Starts both requests together, before anything renders: on hover, on navigation, in a router's loader. */
export function preloadTodoPage(api: Api, id: string) {
  void api.preload(todoDetails, id);
  void api.preload(todoComments, id);
}

// src/TodoPage.tsx
import { Suspense } from 'react';
import { todoDetails } from './details';
import { startQuery } from './graphql';
import { todoComments } from './pageQueries';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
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
import { Provider } from '@tactiql/runtime/react';
import { lineOf, requestLog } from '@tactiql/runtime/testing';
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
        id, text: 'Write the compiler', status: 'OPEN',
        author: { id: 'u1', name: 'Ada', todoPages: { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } },
        // The details read five comments; the slow part asks for twenty: in flight until the test answers.
        comments: ({ first }) => (first === 20 ? slow.then(() => [{ id: 'c1', body: 'Ship it' }]) : []),
      }),
    },
  });
  const log = requestLog(client);
  preloadTodoPage(connect(client), 't1');
  // Both went out before either answered (each preload looks in the cache first: `cache` entries, no request).
  const requests = () => log.filter((entry) => entry.outcome !== 'cache');
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery (call: preload)', undefined],
    ['query pageQueries_todoCommentsQuery (call: preload)', undefined],
  ]);

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><TodoPage id="t1" /></Suspense></Provider>));
  expect(container.textContent).toBe('Write the compilerLoading comments…');
  await act(async () => answer());
  expect(container.textContent).toBe('Write the compilerShip it');
  // The render asked for nothing more: the two preloads answered it.
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery (call: preload)', 'network'],
    ['query pageQueries_todoCommentsQuery (call: preload)', 'network'],
  ]);
  await act(async () => root.unmount());
});
```

- The two queries are separate requests: a slow field slows only its own part. Put what may come later in
  its own definition, read by the component that shows it, and keep the fast part's definition free of it.
- In server components the same split is two `api.fetch` (or `api.preload`) calls, the slow one awaited in a
  server component inside `<Suspense>`, which streams in later (`tactiql agents server-components`).
- Not built: `@stream` (a list whose items arrive one by one): a feed's pages are the way today.
