# Parts that come later

`<Later>` (`@defer`) and a part of a page with its own query.

## A slow part of a page

One request, its answer in parts: what the components inside `<Later>` read comes after the rest
of the response (`@defer`). `<Later>` is a `QueryBoundary` whose children's data may arrive later,
with the same `pending` and `fallback(error, retry)`; the header shows with the first part, the
comments when theirs arrives. The types do not change: `Comments` takes `Todo`.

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

- A part is what the components rendered inside one `<Later>` read: each one's fragment is spread
  with `@defer(label: "<Function>_<Component>")` (`_2`, `_3` for more of the pair in one function),
  the function after its module as fragment names have it (`TodoPage_Comments` in `TodoPage.tsx`,
  `list_Row_Comments` for `Row` in `list.tsx`), so two modules' parts never share one. The label
  is in the document, so in the persisted id. A tag picked at run time (`const Read = open ?
  Comments : Done`, `byKind[kind]`) is a part for each component it may be, labelled after each
  (`TodoPage_Comments`, `TodoPage_Done`). In a list row, `<Later>` in the row's
  component is one part per row; so is a component with `<Later>` rendered for two objects
  (`<SlowRow todo={first} />`, `<SlowRow todo={second} />`): one label, a part at each. A component
  given two objects of the query (`<Comments todo={todo} viewer={viewer} />`) has a fragment for
  each, so it is two parts (`TodoPage_Comments`, `TodoPage_Comments_2`) that its `<Later>` waits
  for together; hand it one object (read the viewer through the todo, or pass a plain value)
  for one part.
- What `pending` and `fallback` render shows while the part is on its way, or instead of it: a
  component given there (`pending={<Title todo={todo} />}`) is not part of it, its data comes
  with the first part.
- Read the slow fields in a component inside `<Later>`: a read written inside it in the parent's
  own code (`{todo.comments().length}`, or a prop, `count={todo.comments().length}`) runs before
  the part arrives (TACTIQL1344). A field also read outside `<Later>` comes with the first part, key
  fields always (of each member, for a union's object), and so does the key a `startQuery(todo)`
  inside asks by, whatever `keyFields` says: it starts its own request with it; `tactiql print` says so on the field
  (`# with the first part: also read at ...`) and `tactiql why` on a read inside a part names the
  part. A read outside under another condition does not count: in `open ? <Later><Title
  todo={todo} /></Later> : <Title todo={todo} />` the part has `text` whenever `open`. A component
  inside `<Later>` whose fields all come with the first part is spread without `@defer` (a part of
  its own would be a payload for nothing); a `<Later>` all of whose components are so defers
  nothing, TACTIQL1345: the warning names the fields and where they are read outside it, or says
  they are key fields or the key a `startQuery(todo)` asks by; a `<Later>` with no component given query data inside it says that instead.
- `<Later>` shows its children when every field the part brings is on its object. A part with a
  field it may not bring (`{open && todo.done}` in the component, a field whose arguments are the
  component's) cannot be told by its fields: that `<Later>` shows its children once the whole
  response is complete.
- The server must answer `@defer` (graphql-js 17 with `experimentalExecuteIncrementally`, GraphQL
  Yoga, Apollo Server do): the compiler reads it from the schema. Without the directive in the SDL,
  `<Later>` is TACTIQL1347; `later: 'defer'` in the config says the server answers it anyway.
  [What the server sends](#what-the-server-sends) has the response format, and a `fetch` that
  answers in parts in-process.
- In a feed's rows (`startPages`), `<Later>` around a row's slow part is one part per row of
  every page: each page's request carries the `@defer`, and a nested feed's page one, which comes
  with its parent's query, has the part there under the same label. In a signals component,
  `<Later>` around a component given `api.live()` data defers it in the live query; what a
  `computed` or an `effect` reads comes with the first part like any read outside `<Later>`. The
  runtime shows these parts as below.
- A part inside a mutation's or a subscription's result is an error (TACTIQL1346). A mutation's
  result is awaited whole: `await mutate()` resolves with it, its optimistic value gives way to it
  and the cache writes it once, so nothing shows its first payload early. Each event of a
  subscription is already whole. `lazy()` never makes a part; around a lazy component, `<Later>`
  defers its fields as for one imported, and its code loads when it renders, once the part came
  (`pending` shows until both are in).

### What the server sends

A response in parts is a `multipart/mixed` body with the boundary `-`: each payload is a part
with its own `Content-Type: application/json` and is followed by its boundary, and `--` ends
the body. urql hands a payload out once the boundary after it is in, so a server that waits to
write the boundary holds the part back. GraphQL over SSE works too: `Content-Type:
text/event-stream`, an `event: next` with the payload as `data` for each payload, and
`event: complete` at the end. A server answers in parts only when the request has a `@defer`
that applies; otherwise it answers with plain JSON.

An in-process server for a demo or a test (a `fetch` given to urql's `Client`, as the examples'
`src/server.ts` are) runs graphql-js 17's `experimentalExecuteIncrementally` and writes its
`initialResult`, then each of its `subsequentResults`. The schema it runs must declare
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

`new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange], fetch: deferFetch(schema, rootValue), preferGetMethod: false })`
uses it: it reads the request from a POST body, and urql sends a query as GET unless
`preferGetMethod` is `false`. A Next.js route handler answers the same way:
[`examples/next/src/app/graphql/route.ts`](../../examples/next/src/app/graphql/route.ts).

### What `<Later>` does while the page runs

- **One request.** The first payload answers a first load: the page renders with it, each
  `<Later>` whose part has not come shows `pending`, and only the objects on a part's path are
  new when it arrives, so memoized components beside it do not render again. A server that
  answers in one piece never shows `pending`.
- **Only a first load shows parts as they come.** A refetch, a poll, an ask after a mutation,
  `keepPrevious` with new variables and the render of a server that does not stream show what
  they bring once the response is complete; a `<Later>` never goes back to `pending` for data
  on screen. With `keepPrevious`, the previous object and its parts stay until the new one's
  response is complete.
- **A part that fails** shows that `<Later>`'s `fallback(error, retry)` with the errors that came
  under its object; the rest of the page stays. `retry` asks that part alone when its object can
  be asked by its key (it implements `Node`, or the config's `refetch` names a field for its
  type) and is in no list: one request, `<label>_retry`, by the object's key (`part` in the
  request log), whose answer the query keeps, in its cache too. Otherwise (a part in each item
  of a list, an object without a key, a client without a cache or the app's own urql client) it
  asks the query again (`refetch: retry`) and shows its answer once complete; `tactiql print` says
  which for each part (`# <Later> TodoPage_Comments: a retry asks the part alone, by
  todo(id:)`). Two parts retried at once are two requests; one retried while the query's
  response is still open is given to it once that ended, and one that fails again shows its
  `<Later>`'s fallback with the new error. With `partial: true`, a nullable field that failed is
  `null` and `errorsOf(data)` lists it. A `refetch()` the app calls ends the fallback once its
  answer brings the part. A response that ends without the part (a connection cut)
  shows "the part TodoPage_Comments did not arrive"; a part that never comes stays `pending`.
  The fallback is for a part that was never in: a refetch or a poll whose part fails is a failed
  refresh like any other, so the part on screen stays, `refetch()` rejects, the request log says
  so, and `isStale` and `errorsOf` speak of the data on screen and the result it came from.
- **A reader that comes back** (a page left midway and back, a tab toggled, variables changed
  and changed back) shows at least what it showed when it left: the first part with its
  `<Later>` `pending`, never its Suspense fallback. Only the request differs. A part still
  coming on the server's stream needs none: the rest reaches the reader as if it had stayed.
  The browser's own response ended with its last reader, so coming back asks once (`stale`,
  cause `parts`), and the first part the cache kept shows meanwhile, until the new response's
  first part replaces it. Without a cache, or once the cache no longer has that first part (a
  mutation made urql's document cache drop it), nothing is kept: the Suspense fallback shows
  until the new first part.
- **Mutations**: an optimistic value or a mutation's result never writes a field a part has not
  brought, so a `<Later>` never shows its children early. With Graphcache, a mutation that
  settles while a first load's parts are coming asks that query again, also one that says to
  refetch nothing: the response from before it would write its older fields over the result
  with its last part. The parts come with that request; urql's document cache asks nothing
  then ([Mutations](mutations.md#objects-the-result-does-not-return-patch)).
- **A feed's rows**: page one and each `loadMore()` show their first payload, and each row's part
  as it comes; a refresh of the feed shows what it brings once complete. A row's part that fails is
  that row's `<Later>`'s: the page stays, and `retry` asks that page again
  (`page ... (refetch: retry)` in the request log).
- **`api.live()`**: a live query's first load shows its parts as they come; `refetch()` shows what
  it brings once complete. Its `error` signal is the query's own: a part that fails shows its
  `<Later>`'s fallback while `error` stays `undefined` and the rest stays, and `retry` sends one
  request: the part alone or the query (`query ... (refetch: retry)`), as above.
- **On the server** (`api.fetch`, `api.preload`, the HTML pass, `<Hydrate>`) a result is sent
  only when complete, unless the server's api streams (below; under `@tactiql/next` it does):
  the HTML has every part, and the browser hydrates it without a request. That is what a
  renderer that cannot wait for a suspended boundary needs (`renderToString`). A part that
  failed renders its `<Later>`'s fallback in React's HTML, beside the rest of the page, and the
  browser hydrates that without a request; in a render whose output serves other visitors (a
  prerender, a `'use cache'` scope) the query fails instead, so no cache keeps the failure.
  Under Next.js: at `next build`, a prerendered page whose part fails fails the build (`Error
  occurred prerendering page …`, then the query's error), and one whose part came is built
  whole and asks nothing; at a request, a part that fails under `'use cache'` shows the route's
  `error.tsx`, not the `<Later>`'s fallback, and the failure is not cached: the next visit asks
  again. When that is not what you want, keep the slow part outside the cached scope: there its
  failure is its `<Later>`'s fallback.
  A server whose renderer streams says so on its api: `connect({ url, stream: true })`
  (React's `renderToPipeableStream` or `renderToReadableStream`). There a query in parts
  answers with its first part, `api.fetch` and `api.preload` too (outside a render as well: a
  route handler, a server action), and its type stays the same: fields under `<Later>` are read
  inside it. The page's HTML streams with each `<Later>`'s `pending`, and the part's HTML
  follows when the part came; one that failed, or that the GraphQL server's response ended
  without (a stream cut early), renders the `<Later>`'s fallback there. Each part, and the word
  that a response ended, reaches the browser in a script ahead of the HTML it belongs to, so
  hydration asks nothing, also when it runs before the part's HTML arrived, and a part that
  failed or did not come shows the same fallback after it, with no request until `retry`. A
  script after the response's first carries only what its part added: a part per row costs
  that row's fields and a few hundred bytes of script around them, not the whole result
  again. The objects `api.fetch` gave get the part's fields
  when it comes, all of a part's in one step: serialized at once (`Response.json({ text:
  todo.text })` in a route handler) they are the first part, and nothing changes under a
  copy. In a server component `<Later>` waits for its part, so the payload streams the same way
  (a navigation too), and `<Hydrate>` sends the first part with a promise of the rest, which
  the client components under it read when it came; a client component that preloads the query
  a server component fetched shares its one request. Next.js renders so: under `@tactiql/next` a
  server api streams unless it says `stream: false`. What holds the render (and the request)
  open is the response: it is read until its last part came, a part failed, the stream was
  cut, or the call's `signal` aborted. A page's response that ends before the part (the
  visitor left, the server's timeout, a redirect or a not-found page answered first) ends the
  request to the GraphQL server too when the api knows the response's signal:
  `connect({ url, stream: true, signal })`, or `signal: () => …` returning the current
  request's when the api is made once for every request. Under `@tactiql/next` an api knows it
  without the option: Next.js's response, none in `after()`, which runs once the response
  ended. The queries and subscriptions still open under it are torn down, as when their
  reader leaves; a mutation runs to its end. Without a signal the request runs to its end,
  and nothing reads it. In a render whose output serves other visitors (a
  prerender, a `'use cache'` scope) the result is complete, as without the setting: a cache
  never keeps half a result. `stream: true` under a renderer that does not stream sends the
  first part with `pending` and nothing after: once the page loaded, the browser says so in
  development, with the fix, and asks for the query once, so no `<Later>` stays `pending`. A
  query the network already answered complete by then (a `refetch()`, a poll) shows its part:
  nothing is asked or said for it. A reader that comes back before the rest shows the first
  part and asks nothing (a reader that comes back, above). Preact has
  no `<Hydrate>` yet to send each part with its HTML: a Preact server renders the complete
  result (`renderToStringAsync`), `stream: true` or not, and says in development that the
  setting is for React.
- **Formats**: graphql-js 17's incremental delivery (`pending`, `incremental` by `id`,
  `completed`, as `experimentalExecuteIncrementally` sends it) and the earlier one (parts by
  `path` and `label`, `legacyExecuteIncrementally`), over `multipart/mixed` and over
  `text/event-stream` (GraphQL over SSE: an `event: next` per payload, `event: complete` at the
  end). A part that fails as a whole in graphql-js 17 arrives as
  `completed[].errors`, which urql (6.0.4) drops; tactiql keeps them.
- **Graphcache** (9.0.3): as above. Graphcache hands out a read of its cache that lacks a
  deferred part as still coming, also once nothing of it is on its way, and urql (6.0.4) then
  forwards no other request of that query. tactiql knows when the response ended: after a part that
  failed or a connection cut, `<Later>` shows its fallback, and `retry` sends one request
  (tactiql lets urql go of the query first). Mounting a query whose cached data lacks a part (the page
  was left midway, or other queries wrote the rest) asks once (`stale`, cause `parts`). Memoized
  components beside a part render again when it arrives: Graphcache builds each result anew.
- **Why did it fetch?** Each entry of a response in parts lists its parts (`entry.parts`:
  `label`, `path`, `outcome`), and `log.parts` has them in arrival order:

  ```txt
  query TodoPageQuery: first part
  query TodoPageQuery: TodoPage_Comments at todo_ddac779b
  query TodoPageQuery: complete
  ```

  (`… failed` for a part that came as errors only, `ended without TodoPage_Comments at todo_ddac779b`
  for a cut stream; the development console prints the same lines.)
- **Tests**: `mockClient` answers `@defer` with no new syntax: a part comes once its fields
  settle (a fixture's field may be a promise), after the rest; a field that throws fails its
  part. `mockClient(fixture, { defer: false })` never splits.

**In Next.js** (webpack and Turbopack, `next dev` and `next build`) a server api streams unless
it says `stream: false`. A server component's `api.fetch` answers with the first part, and a
preload for `<Hydrate>` sends it with a promise of the rest: the HTML streams the first part with
each `<Later>`'s `pending`, and the part's HTML when it came. The shell hydrates before a slow
part's HTML arrived, and the part after it, without a request or a recoverable error. A soft
navigation's payload streams the same way and renders the part from it, asking nothing; a
client component's query the server did not preload is asked in the HTML pass, and in the
browser after a navigation, which shows `pending`, then the part. A part that failed shows its
`<Later>`'s fallback in the HTML and after hydration, asking nothing. `<Link>`'s default
prefetch of a dynamic route holds no data. A full prefetch (`prefetch={true}`), and with Cache
Components a runtime prefetch of a `'use cache: private'`, end once the part came and hold it.
A `'use cache'` around `api.fetch` stores the result once complete, never half: a request it
answers asks nothing and shows no `pending`. (See `examples/next`.)

## A part that may come later

For a server without `@defer`, or a part another request should fetch:
The part that may come later is a component with its own query, both
preloaded together; a list that arrives in pieces is a feed ([Pagination](pagination.md#pagination)).

The header below runs the todo's definition (the details panel runs it too); the comments are a
definition of their own. One function preloads both, so both requests go out at once, before anything renders (on hover, on navigation, in a router's
loader). The header shows when its answer is in; the comments, a component with its own query
under `<Suspense>`, show their fallback until theirs is. Without the preload the comments'
request would start only once the header rendered. A slow field slows only its own part: keep it
out of the fast part's definition. In server components it is two `api.fetch` calls, the slow
one awaited in a server component inside `<Suspense>`, which streams in later.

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
