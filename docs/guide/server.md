# Server rendering

React server components, `<Hydrate>`, server actions and signed-in apps; server rendering without
server components.

## Server components

With React server components (Next.js's app router), a server component awaits a
definition and passes the data on as props; a client component that needs live data runs
the same definition with `startQuery()`, and `<Hydrate>` hands it what the server fetched.
Set `serverComponents: true` in the config, and in Next.js wrap the config in `withTactiql()`
([Next.js](setup.md#nextjs)). See [`examples/next`](../../examples/next).

Preact has no server components and no `<Hydrate>` yet. A Preact app renders on the server
with urql's `ssrExchange`: render with `renderToStringAsync` of `preact-render-to-string`
(it waits for every `startQuery()`), send `ssr.extractData()` with the HTML, and `hydrate()`
in the browser with a client whose `ssrExchange({ isClient: true, initialState })` restores it.
The first render uses the restored data without a request, whatever the policy says. Live queries read
it too: `await api.preload(definition, arg)` before rendering on the server.

```tsx
// src/api.ts
import { cache } from 'react';
import { connect } from './graphql';

// One client per request: React's cache() keeps it for the request's render.
export const getApi = cache(() => connect({ url: 'http://localhost:4000/graphql' }));

// src/queries.ts
import { defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));

// src/app/todos/[id]/page.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { QueryBoundary } from '../../../graphql';
import { todo } from '../../../queries';
import { Author } from './Author';
import { Status } from './Status';

export default async function TodoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = getApi();
  const data = await api.fetch(todo, id);
  if (!data) return <p>Not found</p>;
  return (
    <Hydrate api={api}>
      <h1>{data.text}</h1>
      <Author todo={data} />
      <QueryBoundary fallback={<p>Could not load the status.</p>}>
        <Status id={id} />
      </QueryBoundary>
    </Hydrate>
  );
}

// src/app/todos/[id]/Author.tsx
'use client';
import type { Todo } from '../../../graphql';

export function Author({ todo }: { todo: Todo }) {
  return <p>by {todo.author.name}</p>;
}

// src/app/todos/[id]/Status.tsx
'use client';
import { startMutation, startQuery, useAction } from '../../../graphql';
import { todo } from '../../../queries';

export function Status({ id }: { id: string }) {
  const data = startQuery(todo, id);
  const mutation = startMutation();
  const [toggle, toggling] = useAction(async () => {
    await mutation.toggleTodo({ id }, { optimistic: { id, status: data?.status === 'DONE' ? 'OPEN' : 'DONE' } });
  });
  return <button disabled={toggling} onClick={() => toggle()}>{data?.status}</button>;
}
```

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id status text ...Author_todo }
}

fragment Author_todo on Todo { author { id name } id }
```

- **Props from a server component are a snapshot.** The fields a client component reads
  of them (`Author` above) are in the server's operation, as a component's fragment is,
  through `async` components, `await`ed promises (`params`, `Promise.all`), server
  components rendered inside `Suspense`, and a promise started and not awaited
  (`api.fetch(definition, arg)` passed as a prop, read with `use()`, `await` or `.then()`). They do not change after the page is rendered:
  for data that should, run the definition in the client component.
- **Live data is `startQuery(definition, arg)` in a client component** under `<Hydrate api={api}>`.
  `<Hydrate>` sends the results of the definitions the request's api fetched and
  preloaded (`void api.preload(definition, arg)` for one only the client components read);
  the tab's client takes them before its children render, so they render with no request
  and do not suspend, whatever the request policy (the policy applies from then on). A
  reader above it (a client layout around the `<Hydrate>` that runs the same query) renders
  before that and asks the network itself, once, whether the server streams or not: put the
  `<Hydrate>` above it. The
  rule: a `<Hydrate>` gives its children the newest result its request has for each query,
  and a result newer than what the tab's client holds replaces it for every reader. So a
  `<Hydrate>` nested or inside a `Suspense` boundary that streams later sends what the ones
  before it did not, or fetched again since; `router.refresh()` and a navigation update the
  mounted readers without a request; and a result fetched before a mutation or an
  `optimistic` value the tab already has does not overwrite it. The render that hydrates
  shows what the server rendered, so React keeps its HTML: a value pending in the tab (a
  mutation called before the hydration rendered, from code that runs at start-up) shows in
  the render right after it. A result `<Hydrate>` sends
  counts as fetched when the server's request for the page started (the browser counts
  that back from when the request's HTML began to arrive, not when its own chunk did), so
  however late its part of the stream arrives it never replaces what the tab fetched,
  mutated or accepted after that; two results of one request go by when the server
  fetched them. Results of `api.query()`
  and failed results are not sent. A query no server component fetched is requested where
  the client component renders; in Next.js (with `withTactiql()`) what the server's HTML pass
  fetched streams in the HTML, so the browser does not request it again, whichever client
  `<Hydrate>` has (its own, or a Provider's made by `connect(options)`). A Provider client
  the server shares between requests (made once, at module level) holds what each request
  fetched: from its second request on, `<Hydrate>` renders that request from a client of
  its own, as without a Provider, restores nothing into the shared one, and says so once,
  so no page holds or sends another request's data. Make it per request
  (`useState(() => connect({ url }).client)`).
  `<Hydrate url="/graphql">` gives the browser another address than the server's. Under
  a urql `Provider` of your own, `<Hydrate>` restores into the Provider's client and
  follows it: when the app switches clients (signing out, another account), everything
  below reads and requests with the new one, and a payload the page rendered for the
  old client is not restored into it, also when the page mounts again with it (a sign-in
  after a sign-out, a `key` on the Provider, a route the router shows again from what it
  kept); nor is what the server's HTML pass streamed for the old client, a chunk that
  arrives late included. A payload that first reaches the browser after the switch (a
  navigation the old account started, or the new one's) cannot show whose it is: it is
  not restored, and its readers ask the new client (in development, a note says so once).
  To have it restored, give `connect({ session })` the same opaque id of the signed-in
  session on the server and in the browser (a random id kept with the session, never a
  credential nor derived from one): a payload and a script name it, and only a client of
  that session restores them, after a switch, from the back/forward cache or from what the
  router kept. Without it, a switch is seen through `connect(signal)`, and when a
  `<Hydrate>` mounts under another client than the tab's last `<Hydrate>` had, also with
  routes without one between (a sign-out page): a route the router prefetched for the old
  account is not restored, and its readers ask the new client. A client made again for the
  same account (a layout that remounts it, a hot reload that runs its module again) is a
  switch too, and asks again; StrictMode's second mount and a hot reload that keeps state
  keep the client and cost nothing. Not seen: a switch before the tab's first `<Hydrate>`
  (the old account mounted none); give `session` then.
- **Server components have no hooks**: `startQuery()` and the other hooks in a function
  the server runs are an error (TACTIQL1185): a function a route exports (re-exports included:
  `export { default } from './Impl'`, `export * from`, through barrels), a server action
  (the exports of a `'use server'` module, or a function whose body starts with `'use
  server'`, whoever imports it: a client component's button, usually), or one a server
  component calls or renders (through the project's functions and components, and the
  values on the way: `tabs.a` and `tabs[key]` of a constant object, `cond ? A : B`, a
  component passed as a prop or an argument and rendered where it is received, what a
  higher-order function returns or renders, `memo(A)`, `forwardRef(A)`, `createElement(A)`,
  what a library function is handed: `items.map(Row)`; and lazy loading: `await
  import('./A')`, `lazy(() => import('./A'))`, `dynamic(() => import('./A'))` render the
  module's export on the server, `dynamic(..., { ssr: false })` does not), with no `'use client'` module on
  the way; the error names where it is called or rendered. Not followed: a component kept
  where only the run decides (a `let` assigned later, an array or a `Map` filled at run
  time); React's own error reports that one when the page renders. A
  module may export both a helper the server calls and a component only client components
  render. Put `'use client'` at the top of the module that calls the hook. In a Next.js
  project the routes are its route files by their place (`page`, `layout`, `template`,
  `default`, `loading`, `error`, `not-found`, `route`, metadata files such as
  `opengraph-image.tsx` under `app/` or `src/app/`, route groups, parallel and intercepting
  routes included, private `_folders` not; `proxy`/`middleware` and `instrumentation` beside
  it), with the `pageExtensions` and `distDir` of `next.config.*`, whoever else imports them
  (a test, a story, another route). `withTactiql()` hands those to the compiler and `tactiql
  check` reads `next.config.*`. Elsewhere (another framework), a route is a module nothing
  in the project imports but tests; `serverComponents: { entries: ['src/routes/*.tsx'] }`
  names more. Dev servers (Vite, webpack, Turbopack) report it on the edit that causes it,
  without a restart: a route file created, a module that starts rendering the component a
  page hands it, though it does not import the module with the hook.
- **One client per request**: `connect({ url })` at the top of a module a server imports
  serves every request with one cache (TACTIQL1186, a warning); wrap it in React's `cache()`.
  `connect(options)` makes the urql client: urql's `cacheExchange` and `fetchExchange` (or
  the `exchanges` you pass), with the exchange that hands out what `<Hydrate>` sent before the last one.
  The browser's client gets the `url`, `preferGetMethod` and `requestPolicy`; `fetchOptions`
  (a server's credentials) stay on the server.
- **Snapshots stay plain data**: the data a server component reads crosses into client
  components as plain objects. In development builds, the exported components of
  `'use client'` modules check what they read of their props again, so a field the server
  did not select throws, naming it, as in a client-only app.
- **Route files are named by their route**: the fragments and operations of a `page.tsx`,
  `layout.tsx`, `route.ts` (and Next.js's other route files) under `app/` take its route
  (`app/todos/[id]/page.tsx`: `todos_id_page_...`), so every route can call its component `Page`.
- **Mutations**: in a client component, `startMutation()` with `useAction()` and
  `optimistic` updates what is on screen at once. A server action runs
  `getApi().mutation.field(args)`; `revalidatePath()` (or `router.refresh()` in the
  client) renders the server components again, and the client component that called the
  action applies what it returns to the tab's readers with `api.accept(result)`, which
  updates the objects it holds wherever they are shown (`{ refetch: ['Todo'] }` also
  refetches the queries that can contain those types; it finds objects by `id`, or by the
  config's key fields given as `{ keyFields, keys }`; a list of objects with key fields in the
  result, a todo's tags, is not written, as a mutation's is not: development says so, and
  `{ refetch: ['Todo'] }` asks the queries that hold the todo again). A `QueryBoundary` in a
  server component takes a node as its `fallback`: a function cannot be passed to a client component.

```tsx
// src/app/actions.ts
'use server';
import { revalidatePath } from 'next/cache';
import { getApi } from '../api';

export async function toggle(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  revalidatePath(`/todos/${id}`);
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}

// src/app/ToggleButton.tsx
'use client';
import { useClient } from 'urql';
import { connect } from '../graphql';
import { toggle } from './actions';

export function ToggleButton({ id }: { id: string }) {
  const api = connect(useClient());
  return <button onClick={async () => api.accept(await toggle(id))}>Toggle</button>;
}
```

With `{ refetch }`, `accept` also asks again the queries that can hold those types:

```tsx
// src/AcceptToggle.tsx
'use client';
import { useClient } from 'urql';
import { connect, type Todo } from './graphql';

export function AcceptToggle({ todo, toggle }: { todo: Todo; toggle: (id: string) => Promise<unknown> }) {
  const api = connect(useClient());
  return <button onClick={async () => api.accept(await toggle(todo.id), { refetch: ['Todo'] })}>{todo.status}</button>;
}
```

### Signed-in apps

Data that depends on who is signed in comes from an api made per request from the
visitor's session, flagged as theirs. Pages that are the same for everyone come from an
api with the server's own credentials, never flagged. Keep the two apart. In your app the
visitor's `getApi` is the one `src/api.ts` exports, now async (`await getApi()`); here it has a
file of its own beside that one:

```ts
// src/visitor-api.ts
import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from './graphql';

/** The visitor's: their session becomes the token of every request the server makes for them. */
export const getApi = cache(async () => {
  const jar = await cookies();
  const token = jar.get('session')?.value;
  return connect({
    url: process.env.API_URL!,
    preferGetMethod: false,
    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },
    clientComponentsAsVisitor: true,
    // The session's opaque id (random, kept with the session, never the token): the browser's
    // client of this session is made with the same one (`connect({ url, session })`).
    session: jar.get('session-id')?.value,
  });
});

// src/service-api.ts
import { cache } from 'react';
import { connect } from './graphql';

/** The server's own, for pages that are the same for every visitor (no flag, no cookies()). */
export const getServiceApi = cache(() =>
  connect({ url: process.env.API_URL!, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),
);
```

- **Name the session.** What `<Hydrate>` sends names the `session` it was rendered for, and the
  browser restores it only into a client of that session (the browser's session client:
  `connect({ url, session })`, see [Sign-in and sign-out](definitions.md#sign-in-and-sign-out-connectsignal)). Without it, a payload
  that first reaches the browser after a sign-in, a sign-out or another account cannot say
  whose it is: it is not restored, and its readers ask again (in development a note says so,
  with the line to write).
- **Credentials stay on the server.** `connect(options)` hands every urql client option to
  the server's client (`url`, `fetch`, `fetchOptions`, an object or a function called per
  request, `preferGetMethod`, `requestPolicy`, `exchanges`, ...). The browser's client is
  made from `url` (or `<Hydrate url>`), `preferGetMethod` and `requestPolicy` only:
  `fetchOptions`, `fetch` and `exchanges`, and even their names, are in no page (the
  example's end-to-end test looks for the token in the HTML and the Flight payload of
  every page). Reading `cookies()` makes the route dynamic.
- **What the browser sends.** The tab's client requests the `url` with the browser's own
  cookies and nothing else of yours, so the GraphQL route reads the session from the
  cookie as well as from a bearer token (the example's `src/app/graphql/route.ts`). With
  persisted operations the browser sends ids only: an id is no credential, and the route
  checks the session of every request, refusing an anonymous one. Headers of the
  browser's own go in a client of your own, in a urql `Provider` above `<Hydrate>`.
- **The HTML pass.** Next.js renders client components on the server too, and a query no
  server component fetched (a client component's `startQuery()`) is sent from there. With
  `clientComponentsAsVisitor: true` it goes out with the api's options, as the visitor:
  `<Hydrate>` files them (never the client) in the server's memory under a random 128-bit
  handle, the page carries only the handle, the HTML pass makes its client from them, and
  the entry is gone when the response ended (Next.js's `after()`; at the latest some
  minutes after it was filed). Two visitors at once never see each other's options or
  data, also when one of them waits long. A handle that finds nothing (a request that
  was aborted) gives the anonymous client, silently. The browser never looks a handle up.
  Without the flag the HTML pass is an anonymous visitor, as before: what the API refuses
  it renders as the `Suspense` fallback and the browser asks again. In development tactiql
  says so, once per query, naming the flag. Or leave the flag out and fetch it in the
  server component, where the api has its options: `void api.preload(definition, arg)`.
  Each `<Hydrate>`'s HTML pass is its own api's: a page's `<Hydrate>` of the visitor's api
  inside a layout's `<Hydrate>` of the server's own api renders the page's client
  components as the visitor and the layout's as an anonymous visitor (the layout's api
  keeps no flag); it does so under a urql `Provider` too. A `<Hydrate>` without the flag
  inside a flagged one uses the outer boundary's client, as the browser does.
- **Never the flag on an api with the server's own token**: what client components fetch
  with it would be rendered into a page every visitor gets. `<Hydrate>` refuses a flagged
  api, with an error in the server's log, where there is no visitor (a prerender: at build
  time, for revalidation, a static shell, a `'use cache'` scope) and when it is given the
  same one in two requests; `tactiql check` warns (TACTIQL1270) of a flagged `connect()` at a
  module's top level, or in a function that neither reads `cookies()` or `headers()` (also
  through a function of the project it calls, such as a `getSession()`) nor takes a
  request. It finds the flag where the options are written: in the call, a constant, a
  spread, under `satisfies` or `as const`, in a function that returns them. Where it cannot
  see them, TACTIQL1186 comes without its automatic fix, which would make such a client per
  request with its flag. Neither the check nor `<Hydrate>` can tell where a token comes
  from: an api made in a function that reads the cookie but is given the server's own
  token is the visitor's as far as either can see.
- **A mutation as the member** is a server action whose api is made the same way:
  `await getApi()` there reads the action's request's cookie. Followed by
  `revalidatePath()`, the page's server components run again, and client components
  reading what they preloaded show the new data without a request of their own. A route
  handler and `generateMetadata` make the visitor's api the same way.
- **A session the API refuses (401).** A server component's `await api.fetch(...)`
  rejects with urql's `CombinedError`, whose `response.status` is 401. Send the visitor to
  sign in from one place, a helper every server fetch as the member goes through
  (`redirect()` must be called outside urql, so not from a `fetch` option):

  ```ts fragment
  async function asMember<T>(run: (api: Api) => Promise<T>): Promise<T> {
    try {
      return await run(await getApi());
    } catch (error) {
      if ((error as CombinedError).response?.status === 401) redirect('/login');
      throw error;
    }
  }
  const viewer = await asMember((api) => api.fetch(me));
  ```

  A client component's query in the HTML pass that the API refuses renders its
  `QueryBoundary` fallback, and the browser asks again with its own cookie.
- **Signing out**: a server action deletes the cookie, then the page loads again in full
  (`window.location.assign('/login')`), so the tab's client starts again, empty, and asks
  as an anonymous visitor: until then it holds the member's results. A browser that holds
  its own token can switch accounts without a full load instead, with `connect(signal)`
  ([Sign-in and sign-out](definitions.md#sign-in-and-sign-out-connectsignal)). That api is the
  browser's: it takes no options, so `clientComponentsAsVisitor` and `shared` are not
  for it, and a module the server runs never makes it (TACTIQL1186). Set its signal only in
  the browser: in the HTML pass a `'use client'` module's signal is one for the server
  process, every visitor's. A urql `Provider` above `<Hydrate>` gives the client
  `<Hydrate>` uses in the browser (made by `connect(options)`: `connect({ url }).client`).
  In the HTML pass a flagged api's `<Hydrate>` renders as the visitor also under a urql
  `Provider`; an unflagged one renders from the Provider's client while that client
  serves this request alone.
- **One api for every request.** An api made once (at module level) and given to
  `<Hydrate>` in two requests serves both from one cache: the second request's preload of
  an operation with the same variables is answered with the first one's data. In
  development `<Hydrate>` says so once, naming the fix,
  `cache(() => connect({ url }))`. An api of public data made once on purpose says so:
  `connect({ url, shared: true })` (no warning, no TACTIQL1186). It is an explicit word, not
  inferred from an api without `fetchOptions`: no options does not mean public data.
  `shared` and `clientComponentsAsVisitor` together throw. What a shared api shares is its
  options, and with them its cache: a request gets another request's result from it only
  for the same operation with the same variables. It never shares one request's results
  with another request's page: each `<Hydrate>` sends what its own render ran or preloaded
  (with React Server Components, where each request is a render of its own; elsewhere, as
  under `renderToString`, nothing tells two requests apart and a shared api's `<Hydrate>`
  sends nothing, so the browser asks), and the HTML pass streams nothing of it. A query's
  variables travel in the URL of its request unless `connect({ preferGetMethod: false })`
  (urql sends a query as GET when the URL is short enough; a mutation goes as POST), so a
  token in a variable is in the access logs of the GraphQL server and of every proxy on
  the way. `shared: true` is the app's
  promise that the api's options are the same for every visitor; in development tactiql reports,
  as an error once per url, what it can see of a broken one: `fetchOptions` given as a
  function that returns other options from one request to the next, and the api made
  again with options it had before after others (per request, with each visitor's; a hot
  reload makes it again with new options, which is not said). What else the options vary by (a `fetch` of your own reading
  the request) it cannot see.

An api of public data, made once on purpose:

```ts
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql', shared: true });
```

Without `shared`, the same api is TACTIQL1186:

```ts error TACTIQL1186
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql' });
```

**Prerendered pages** (`generateStaticParams`, `revalidate`, and with Cache Components the
static shell and `'use cache'`) are the same for every visitor: their api is the
server's own, without the flag and without `cookies()` (which would make the route
dynamic). What client components under it ask for is sent by the HTML pass as an
anonymous visitor: what the API refuses is the `Suspense` fallback in the built HTML,
and the browser asks again with its own cookie. Who is signed in can be left to the
browser altogether, with React's own hook, as the help desk example's `<Me>` does:

```tsx fragment
// src/Me.tsx
'use client';
import { useSyncExternalStore } from 'react';
import { QueryBoundary, startQuery } from './graphql';
import { me } from './queries';

const subscribe = () => () => {};

export function Me() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  if (!hydrated) return <span />;
  return <QueryBoundary pending={<span />} fallback={<span />}><Name /></QueryBoundary>;
}

function Name() {
  return <span>{startQuery(me).name}</span>;
}
```

While `next build` prerenders, no GraphQL server may be listening. An api for the build
can answer in the same process, with a `fetch` that runs the schema (the help desk
example uses it only when `process.env.NEXT_PHASE === 'phase-production-build'`):

```ts fragment
// src/build-api.ts
import { connect } from './graphql';
import { execute } from './server/schema';

export const buildApi = connect({
  url: 'http://in-process.invalid/graphql',
  fetch: async (_url, init) => Response.json(await execute(JSON.parse(String(init?.body)), `Bearer ${process.env.SERVICE_TOKEN}`)),
  shared: true,
});
```

With Cache Components (`cacheComponents: true`, Next.js 16):

| On a prerendered page | What happens |
| --- | --- |
| A definition fetched in a `'use cache'` function, `<Hydrate>` outside it | Not sent: the function runs in a cache scope of its own, where `cache()` makes another api. A client component reading it asks again: in the HTML pass, which Cache Components only allow inside `<Suspense>` (else the build stops), and in the browser. |
| A `'use cache'` component that fetches and renders its own `<Hydrate>` | Sent with the cached output: the built HTML holds the data, the browser asks nothing. |
| Two `<Hydrate>`s with two apis | Each sends its own; the browser asks nothing. |
| The visitor's api (flagged) in a dynamic hole (`<Suspense>` around the component that reads `cookies()`) | The shell holds the fallback; at request time the HTML pass renders the hole as the visitor, asking once. In `next dev`, Next.js renders each page's HTML again after the response to validate it; that pass asks nothing (no visitor is there). |
| A flagged api in the static shell | Refused at build time (an error in the build's log); the shell holds the fallback. |

Where a flagged api (`clientComponentsAsVisitor: true`) is used, by Next.js's render:

| Render | `<Hydrate>` | `api.fetch` / `api.preload` |
| --- | --- | --- |
| A request (the page, a route handler, `generateMetadata`, a server action) | Files the visitor's options; the HTML pass renders client components as the visitor. | As the visitor. |
| A runtime prefetch (`<Link prefetch>` to a route with Partial Prefetching that reads `cookies()`) | Sends what the server fetched to that visitor's router; no HTML pass runs. | As the visitor: the render is that visitor's alone. A prefetch holds only what cookies and caches give: a fetch inside `'use cache: private'` (with `cacheLife({ stale: 60 })`, 30 s or more) is in it; one outside stays a hole until the navigation. A dev server notes a private cache whose `stale` is under 30 s (TACTIQL1271). A client component's query is in it when the server preloads it there: `void api.preload(definition, arg)` inside the `'use cache: private'` that renders its `<Hydrate>` (the visitor's api); the navigation then asks nothing in the browser. |
| `'use cache: private'` | As in a request: never stored in a server cache across requests. | As the visitor. |
| The build, a static shell, `generateStaticParams`, revalidation | Refused (an error in the log); client components render as an anonymous visitor. | Not reached: reading `cookies()` makes the part dynamic. |
| `'use cache'`, `unstable_cache()` | Refused. | Throws, where the api is made or fetches: the entry would answer every visitor. Mark it `'use cache: private'`, or fetch outside and pass in what the cached part needs. |
| Next.js's development validation of a page (after the response) | Its HTML pass sends nothing; what the payload holds renders. | — |

A render type a later Next.js adds counts as a prerender (refused) until tactiql knows it.

### Directive values from a cookie

Values of the config's operation directives that are the visitor's (a country, a language)
come from where the server and the browser both read them. A cookie is one: the server reads
it with each request, the browser writes it. The countries app beside the Next.js example
([`examples/next/e2e/countries`](../../examples/next/e2e/countries)) does it, and its
end-to-end test runs two visitors with two cookies at once:

```ts example next/e2e/countries
// src/country.ts
import { cookies } from 'next/headers';
import type { CountryCode } from './graphql';

const COUNTRIES: readonly string[] = ['CA', 'US', 'MX'] satisfies CountryCode[];

/**
 * The visitor's country: their `country` cookie, Canada without one. Reading `cookies()` makes
 * the page that calls it render for each request: never at build time, never from a cache.
 */
export async function visitorCountry(): Promise<CountryCode> {
  const value = (await cookies()).get('country')?.value;
  return value !== undefined && COUNTRIES.includes(value) ? (value as CountryCode) : 'CA';
}
```

```tsx example next/e2e/countries
// src/app/shop/[id]/page.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { visitorCountry } from '../../../country';
import { QueryBoundary } from '../../../graphql';
import { product } from '../../../queries';
import { Shop } from './Shop';

/** A product in the visitor's country: the server's requests and the browser's both send the cookie's. */
export default async function ShopPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const country = await visitorCountry();
  const api = getApi(country);
  void api.preload(product, id);
  return (
    <main>
      <Hydrate api={api} url="/graphql" directives={{ inContext: { country } }}>
        <QueryBoundary pending={<p id="pending">Loading…</p>} fallback={<p role="alert">Could not load this.</p>}>
          <Shop id={id} country={country} />
        </QueryBoundary>
      </Hydrate>
    </main>
  );
}
// src/app/shop/[id]/Shop.tsx
'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useClient } from 'urql';
import { connect, startQuery, type CountryCode } from '../../../graphql';
import { product } from '../../../queries';

const COUNTRIES: readonly CountryCode[] = ['CA', 'US', 'MX'];

/** The product in the visitor's country, a picker that changes it, and a link to the next one. */
export function Shop({ id, country }: { id: string; country: CountryCode }) {
  const api = connect(useClient());
  const [picked, setPicked] = useState(country);
  const found = startQuery(product, id);
  const pick = (next: CountryCode) => {
    // The server's next render reads the cookie (a navigation, a reload)...
    document.cookie = `country=${next}; path=/; max-age=31536000; samesite=lax`;
    // ...and this tab's queries on screen ask again in the new country now.
    api.setDirectives({ inContext: { country: next } });
    setPicked(next);
  };
  return (
    <section>
      <p id="shop-price">{found?.price}</p>
      {COUNTRIES.map((each) => (
        <button key={each} id={`pick-${each}`} aria-pressed={each === picked} onClick={() => pick(each)}>
          {each}
        </button>
      ))}
      <Link id="shop-next" href={`/shop/p${Number(id.slice(1)) + 1}`} prefetch={false}>
        Next
      </Link>
    </section>
  );
}
```

- **An api per request.** `getApi(country)` is wrapped in React's `cache()` (the app's
  `src/api.ts`): each request makes its own, with its visitor's values. An api made in a
  module's top level would send one visitor's country for everyone.
- **`<Hydrate directives>` gives the values the server's api was made with.** The browser's
  client sends them, and the results the server fetched hydrate the client components with
  nothing asked. With other values each query asks once (in development a warning says so).
- **The picker** writes the cookie and calls `api.setDirectives()`: the queries on screen ask
  once in the new values, without a reload. What server components rendered keeps the old
  values until the server renders again: the next navigation (or `router.refresh()`) reads the
  new cookie, and its `<Hydrate>` hands the browser a client of the new values. A link with
  `prefetch={true}` renders its page before the click, with the cookie of that moment, so the
  example's links do not prefetch.
- **Static and cached pages hold one visitor's values, or none.** A page Next.js renders at
  build time, or serves from its cache, was rendered once: its HTML, its server components'
  data and its `<Hydrate directives>` hold the values of that render, and every visitor's
  browser then sends them, whatever their cookie says. Read the cookie in the page that uses
  it: `cookies()` makes that render dynamic, one per request, with nothing else to mark (with
  Cache Components, the component that reads it goes inside a `<Suspense>`, and the static
  shell holds its fallback). A cached function (`'use cache'`, `unstable_cache()`) cannot read
  cookies: give it the values as an argument, which keys its entries by them.

## Without server components

A React app that renders on the server itself, with `renderToPipeableStream` or
`renderToReadableStream` and no server components: Vite with a server of its own, TanStack
Start, React Router's framework mode. `hydrationStream()` from `@tactiql/runtime/react` sends
what each `<Hydrate>` and the components under it fetched while the server rendered. It sends a
script ahead of each flush of HTML, so the browser hydrates with no request. When React renders
the whole document (`<html>`), the scripts of its first flush go in its `<head>`.
[`examples/ssr`](../../examples/ssr) is such an app, with its tests.

- `html.wrap(tree)`: the tree to render, `<Hydrate>` in it.
- `html.into(writable)`: for `renderToPipeableStream`, `pipe(html.into(res))`.
- `html.transform`: for `renderToReadableStream`, `stream.pipeThrough(html.transform)`.
- `hydrationStream({ nonce })`: the nonce of a Content Security Policy, on each script.

If the visitor leaves, abort both the React render and the api’s outstanding
queries. Pass an `AbortSignal` to `connect` and abort it when the response closes.
A mutation that has already started runs to completion.

The example sends `Cache-Control: private, no-store` on its HTML, GraphQL
responses and sign-in and sign-out redirects. These depend on the visitor’s
cookie. Keep that header when serving the app behind a proxy.

```tsx example ssr
// src/entry-server.tsx
import { Writable } from 'node:stream';
import { hydrationStream, type HydrationStream } from '@tactiql/runtime/react';
import type { ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import type { PageRequest } from '../server/index.ts';
import { Page } from './App';
import { connect } from './graphql';

/**
 * The page for one request. Its api is made here, for this visitor alone (their cookie):
 * `hydrationStream()` refuses a client another request rendered with, whose cache would answer
 * this visitor with what the last one fetched. `stream: true`: a `<Later>` part streams after the
 * rest of the page.
 */
export function render(request: PageRequest): Promise<void> {
  if (request.res.destroyed) return Promise.resolve();
  const visitor = new AbortController();
  request.res.once('close', () => visitor.abort());
  const api = connect({
    url: `${request.origin}/graphql`,
    fetchOptions: { headers: { cookie: request.cookie ?? '' } },
    stream: true,
    signal: visitor.signal,
  });
  const html = hydrationStream();
  return respond(html.wrap(<Page api={api} />), html, request);
}

/** Streams `tree` into the template: the scripts `<Hydrate>` sends go ahead of each flush of HTML. */
export function respond(tree: ReactNode, html: HydrationStream, { template, userAgent, res }: PageRequest): Promise<void> {
  const [head, tail] = template.split('<!--app-->') as [string, string];
  // A crawler indexes what it gets: the whole page in one flush, every part in it.
  const crawler = /bot|crawler|spider/i.test(userAgent ?? '');
  return new Promise((resolve) => {
    const body = new Writable({
      write(chunk, _encoding, done) {
        res.write(chunk, done);
      },
      final(done) {
        res.end(tail);
        done();
        resolve();
      },
    });
    const ready = () => {
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write(head);
      pipe(html.into(body));
    };
    const { pipe, abort } = renderToPipeableStream(tree, {
      onShellReady: crawler ? undefined : ready,
      onAllReady: crawler ? ready : undefined,
      // Thrown above every boundary: an error page, with nothing of the render in it.
      onShellError() {
        if (res.destroyed) return;
        res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><title>Error</title><p>Something went wrong.</p>');
        resolve();
      },
      // Thrown in a boundary: the browser renders that part itself.
      onError(error) {
        if (!res.destroyed) console.error(error);
      },
    });
    // The signal stops the queries. Stop React and its output as well.
    res.once('close', () => {
      if (!res.writableFinished) {
        body.destroy();
        abort();
      }
      resolve();
    });
  });
}
```

The page is the same tree on both sides. In the browser, `<Hydrate>` gets the tab's api,
made once:

```tsx fragment
// src/App.tsx
export function Page({ api }: { api: Api }) {
  return (
    <Hydrate api={api} url="/graphql">
      <App />
    </Hydrate>
  );
}

// src/entry-client.tsx
hydrateRoot(document.getElementById('root')!, <Page api={connect({ url: '/graphql' })} />);
```

- **An api per request.** Make the server's api in the request's render, with the visitor's
  cookie or token in its `fetchOptions`. An api made once, at module level or kept between
  requests, also one per session, has a cache that holds the last request's results.
  Under `hydrationStream()` a client that served one request's render throws in any
  other's, in development and in production. Its message names the fix: an api made per
  request. A client kept per session saves nothing the page keeps: the browser gets what the
  server fetched through `<Hydrate>`. The rule holds for a urql `Client` given to a
  `Provider` too. Thrown under a boundary, the error goes to `onError`, the boundary's HTML
  is its `pending`, and the browser renders that part with its own api and requests. Thrown
  above every boundary, it goes to `onShellError`: answer an error page there, with nothing
  of the render in it.
- **`shared: true`: the data is the same for every visitor.** Such an api may serve every
  request, as one client for a whole static build does. Its `<Hydrate>` sends nothing, and
  the browser asks for what it shows.
- **The browser's api matches the server's.** `<Hydrate url>` is the endpoint's address as
  the browser has it (the server's api may reach it at another). The browser's api is made
  with that url and with the server's `requestPolicy` and `preferGetMethod`, if it gives
  them. Its `fetchOptions` are its own: the browser sends its cookies itself.
- **`stream: true` on the server's api** lets a `<Later>` part stream after the rest of the
  page, its script ahead of its HTML ([`<Later>` on the server](later.md#a-slow-part-of-a-page)).
  Without it, each query is sent once it is complete.
- **A crawler**: render with `onAllReady` in place of `onShellReady`. The page comes in one
  flush, every part in it, and the scripts are in its `<head>`.
- **Not `renderToString`.** It does not wait for a query: a boundary's HTML is its `pending`,
  and the browser asks. On a server, a component that runs a query outside
  `hydrationStream()` says so in development, once per process: `tactiql: … ran on a server
  outside hydrationStream()`.

Preact renders with `ssrExchange` ([Server components](#server-components)):
`hydrationStream()` is React's.

**TanStack Start**: a server entry of the app's own, `src/server.tsx`, renders with
`renderRouterToStream`. It makes an api per request in the router's `getRouter()` and gives it
to a `<Hydrate>` in the root route:

```tsx fragment
// src/server.tsx
import { hydrationStream } from '@tactiql/runtime/react';
import { createSsrStreamResponse, renderRouterToStream } from '@tanstack/react-router/ssr/server';
import { createServerEntry, createStartHandler, defineHandlerCallback, StartServer } from '@tanstack/react-start/server';

const fetch = createStartHandler(
  defineHandlerCallback(async ({ request, router, responseHeaders }) => {
    const html = hydrationStream();
    const { response } = await renderRouterToStream({ request, router, responseHeaders, children: html.wrap(<StartServer router={router} />) });
    return createSsrStreamResponse(router, new Response(response.body!.pipeThrough(html.transform), response));
  }),
);

export default createServerEntry({ fetch });
```

**React Router** (framework mode): in `app/entry.server.tsx`, make the api for the request,
render `html.wrap(…)` and pipe into `html.into(body)`. A context gives the api to the root
route's `<Hydrate>`, from `entry.server.tsx` and from `entry.client.tsx`:

```tsx fragment
// app/entry.server.tsx, in handleRequest
const api = connect({ url: endpoint, fetchOptions: { headers: { cookie: request.headers.get('cookie') ?? '' } }, stream: true });
const html = hydrationStream();
const { pipe, abort } = renderToPipeableStream(
  html.wrap(<ApiContext value={api}><ServerRouter context={routerContext} url={request.url} /></ApiContext>),
  {
    [readyOption]() {
      const body = new PassThrough();
      // ...
      pipe(html.into(body));
    },
    // ...
  },
);
```

---

Next: [Testing and debugging](testing.md) · [All guides](README.md)
