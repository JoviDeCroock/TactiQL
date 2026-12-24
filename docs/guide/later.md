# Parts that come later

Show a page's header at once while a slow part is still loading. Use `<Later>` when your server
supports `@defer`, and a second query when it doesn't.

On this page:

- [A slow part of a page](#a-slow-part-of-a-page): `<Later>`, one request answered in parts
- [What `<Later>` does while the page runs](#what-later-does-while-the-page-runs): failures,
  refetches, servers, tests
- [What the server sends](#what-the-server-sends)
- [A part that may come later](#a-part-that-may-come-later): a query of its own, without `@defer`

## A slow part of a page

Wrap the slow component in `<Later>`. The page still sends one request. The header shows with the
first part of the response, and the comments when theirs arrives.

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

The compiler puts `@defer` on what `Comments` reads:

```graphql
query TodoPageQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    id
    text
    ...TodoPage_Comments_todo @defer(label: "TodoPage_Comments")
  }
}

fragment TodoPage_Comments_todo on Todo {
  comments_eff763b6: comments(first: 20) {
    body
    id
  }
  id
}
```

`<Later>` takes the same `pending` and `fallback(error, retry)` as a
[`QueryBoundary`](loading.md#loading-and-errors). The type of `todo` doesn't change.

**Your server must support `@defer`.** graphql-js 17 with `experimentalExecuteIncrementally`,
GraphQL Yoga and Apollo Server do. The compiler looks for the directive in your schema, and
`<Later>` is an error without it (TACTIQL1347). If the server supports `@defer` but the schema
leaves it out, set `later: 'defer'` in the [config](configuration.md#every-option).

### Read the slow fields inside a component

Only reads in a component inside `<Later>` are deferred. A read you write directly between the tags
runs before the part arrives:

```tsx fragment
<Later pending={<p>Loading…</p>} fallback="Failed">
  {todo.comments().length /* TACTIQL1344: move this into a component */}
</Later>
```

Three things come with the first part anyway:

- fields that code outside `<Later>` reads too;
- key fields such as `id`;
- what the `pending` and `fallback` elements read.

If that covers everything inside a `<Later>`, there is nothing to defer and you get a warning
(TACTIQL1345). `tactiql print` marks these fields, and `tactiql why` on a read names its part.

### Lists, lazy components and other cases

- In a list row or a feed's row, `<Later>` in the row's component is one part per row.
- A component given two objects of the query is two parts, and its `<Later>` waits for both. Pass
  one object to get one part.
- A `lazy()` component inside `<Later>` works. `pending` shows until both its data and its code are
  in.
- A part in the result of a mutation or a subscription is an error (TACTIQL1346).
- A part with a field that may be left out, such as `{open && todo.status}` with `open` a prop or
  state of the component, shows its children once the whole response is complete.

### What `<Later>` does while the page runs

**Parts show as they come on a first load only.** A refetch, a poll or an update after a mutation
shows its data once the response is complete. A `<Later>` never goes back to `pending` for data that
is on screen. A server that answers in one piece never shows `pending`.

**A part that fails** shows its `fallback`, and the rest of the page stays. `retry` asks for that
part alone when its object can be fetched by its key and isn't in a list. Otherwise it asks the
whole query again. `tactiql print` says which applies to each part. With
[`partial: true`](loading.md#partial-data), a nullable field that failed is `null` and
`errorsOf(data)` lists it.

**A refresh whose part fails** counts as a failed refresh. The part on screen stays, and `refetch()`
rejects.

**Leaving and coming back** shows what was there: the first part, with `<Later>` pending. The
browser asks once more for the rest. If the cache dropped the first part meanwhile, the Suspense
fallback shows instead.

**Mutations** never make a `<Later>` show its children early. With Graphcache, a mutation that
settles while a first load's parts are still coming makes that query run again, whatever its
`refetch` option says.

**Feeds** show each row's part as it comes, on page one and after each `loadMore()`. When a row's
part fails, `retry` asks for that page again.

**Live queries** (`api.live()`) show parts on the first load. A failed part shows its `fallback`,
and the query's `error` signal stays `undefined`.

**In the request log**, `entry.parts` lists each part with its `label`, `path` and `outcome`, and
`log.parts` has them in arrival order:

```txt
query TodoPageQuery: first part
query TodoPageQuery: TodoPage_Comments at todo_ddac779b
query TodoPageQuery: complete
```

**In tests**, `mockClient` answers `@defer` by itself. Make a fixture field a promise to hold its
part back, or let it throw to fail the part. `mockClient(fixture, { defer: false })` answers in one
piece.

### `<Later>` on the server

Without streaming, a server waits for the complete result. The HTML has every part, and the browser
hydrates it without a request.

**With streaming**, the HTML goes out with each `pending`, and a part's HTML follows when it is
ready. Set it on the api when your renderer streams (`renderToPipeableStream` or
`renderToReadableStream`):

```ts fragment
connect({ url, stream: true, signal });
```

`signal` belongs to the page's response. When the visitor leaves, it also ends the request to the
GraphQL server. Pass a function, `signal: () => …`, when the api is made once for all requests.
Without a signal, that request runs to its end.

**In Next.js**, streaming is on by default and the signal is known. Turn it off with
`stream: false`. Hydration and soft navigations need no extra request.

Know these limits:

- With `stream: true`, `api.fetch` and `api.preload` also resolve with the first part. If you
  serialize the result at once, as in a route handler, you get the first part only.
- `stream: true` under a renderer that doesn't stream sends `pending` and nothing more. The browser
  then asks for the query once, and says so in development.
- A part that fails renders its `fallback`, and the browser makes no request until `retry`.
- Cached output is always complete. Under `'use cache'`, a failed part fails the query, so the
  route's `error.tsx` shows and nothing is cached. At `next build`, it fails the build of a
  prerendered page. Keep the slow part outside the cached scope to get its `fallback` instead.
- A Next.js full prefetch (`prefetch={true}`) waits for the parts and includes them. The default
  prefetch of a dynamic route holds no data.
- Preact servers render the complete result, with `renderToStringAsync`, whatever `stream` says.

See [Server rendering](server.md) for the api and `<Hydrate>`, and
[`examples/next`](../../examples/next/README.md) for an app that does this.

### What the server sends

You need this only to write a server or a test that answers in parts. TactiQL accepts these formats:

| | Content type | Each payload | End |
| --- | --- | --- | --- |
| Multipart | `multipart/mixed; boundary="-"` | A part with `Content-Type: application/json`, followed by its boundary | `--` after the last boundary |
| Server-sent events | `text/event-stream` | `event: next` with the payload as `data` | `event: complete` |

With multipart, write the boundary right after each part. urql waits for it before it hands the part
out. Payloads may follow graphql-js 17's format (`pending`, `incremental`, `completed`) or the older
one with `path` and `label`. Answer with plain JSON when no `@defer` applies.

This `fetch` runs a schema in the same process, for a demo or a test. The schema must declare
`directive @defer`.

```ts
// src/deferFetch.ts
import { experimentalExecuteIncrementally, parse, type GraphQLSchema } from 'graphql';

/** A `fetch` for urql's `Client` that runs each request in-process and answers `@defer` in parts. */
export function deferFetch(schema: GraphQLSchema, rootValue: unknown): typeof fetch {
  return async (_input, init) => {
    const { query, variables, operationName } = JSON.parse(String(init?.body));
    const result = await experimentalExecuteIncrementally({ schema, document: parse(query), rootValue, variableValues: variables, operationName });
    if (!('initialResult' in result)) return Response.json(result);
    const encoder = new TextEncoder();
    const part = (payload: unknown, first: boolean) =>
      encoder.encode(`${first ? '---' : ''}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}\r\n---`);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(part(result.initialResult, true));
        for await (const payload of result.subsequentResults) controller.enqueue(part(payload, false));
        controller.enqueue(encoder.encode('--\r\n'));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'multipart/mixed; boundary="-"; deferSpec=20220824' } });
  };
}
```

Pass it to urql, with POST requests so that it finds the query in the body:

```ts fragment
new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange], fetch: deferFetch(schema, rootValue), preferGetMethod: false });
```

[`examples/next/src/app/graphql/route.ts`](../../examples/next/src/app/graphql/route.ts) is a
Next.js route handler that answers the same way.

## A part that may come later

Use this for a server without `@defer`, or for a part that another request should fetch.
Give the slow part its own component with its own query, and preload both queries together. For a
list that arrives page by page, use a [feed](pagination.md#pagination).

In the example below:

1. The header and the comments each have a definition, a query declared outside components.
2. `preloadTodoPage` starts both requests at once, on hover, on navigation or in a router's loader.
3. The header shows when its answer is in. The comments sit under `<Suspense>` and show its fallback
   until theirs is.

Without the preload, the comments' request would start only after the header rendered. Keep slow
fields out of the header's definition, or they slow the header too. In server components, use two
`api.fetch` calls and await the slow one in a component inside `<Suspense>`.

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

---

Next: [Server rendering](server.md) · [All guides](README.md)
