# Server rendering

Fetch on the server and hydrate in the browser without asking twice. This page covers React server
components, signed-in apps, and server rendering without server components.

- [Server components](#server-components): fetch a page, keep parts of it live, run mutations
- [Signed-in apps](#signed-in-apps): fetch as the visitor without leaking their data
- [Prerendered and cached pages](#prerendered-and-cached-pages)
- [Directive values from a cookie](#directive-values-from-a-cookie)
- [Without server components](#without-server-components): Vite, TanStack Start, React Router

## Server components

A server component awaits a query and passes the data down as props. A client component that needs
live data runs the same query itself, and `<Hydrate>` gives it what the server already fetched.

Set `serverComponents: true` in `tactiql.config.ts`. In Next.js, also wrap your Next config in
[`withTactiql()`](bundlers.md#nextjs). [`examples/next`](../../examples/next) is a complete app.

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

One query fetches the page, including what `Author` reads:

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id status text ...Author_todo }
}

fragment Author_todo on Todo { author { id name } id }
```

`Author` and `Status` show the two ways to pass data to a client component:

| | Props, like `Author` | `startQuery(definition, arg)`, like `Status` |
| --- | --- | --- |
| Data | A snapshot from when the page rendered | Live: mutations, refetches and other components update it |
| Request in the browser | None | None at first, when the server fetched or preloaded it |
| Use it for | Content that does not change on the page | Anything the visitor can change |

If only client components read a query, start it on the server without waiting:
`void api.preload(definition, arg)`.

### Rules for `<Hydrate>`

- **Put it above every client component that reads the data.** A reader above it renders first and
  sends its own request.
- **Fetch with a definition.** Results of `api.query()` and failed results are not sent to the
  browser.
- **Give it the browser's address** if that differs from the server's: `<Hydrate url="/graphql">`.
- **It never overwrites newer data.** A result the server fetched before a mutation in the tab does
  not replace the mutation's result. `router.refresh()` and navigations update the components on
  screen without a request.

You can use several, nested or inside `Suspense`. Each sends what the ones before it did not.

### One client per request

Create the api inside React's `cache()`, as `getApi` does above. An api made at the top of a module
serves every visitor from one cache. `tactiql check` warns about it (TACTIQL1186), and a page could
show one visitor's data to another.

The same goes for a urql `Provider` above `<Hydrate>`. Make its client per request:
`useState(() => connect({ url }).client)`.

### Hooks belong in client components

`startQuery()` in a function that runs on the server is TACTIQL1185. Put `'use client'` at the top of
the module that calls it, or fetch with `await api.fetch(definition, arg)`.

Next.js route files are recognised by their place under `app/`. In another framework, a module that
nothing imports counts as a route. Name more with
`serverComponents: { entries: ['src/routes/*.tsx'] }`.

Operations in a route file are named after the route: `app/todos/[id]/page.tsx` gives
`todos_id_page_...`. Every route can call its component `Page`.

A `QueryBoundary` in a server component takes an element as its `fallback`. React cannot pass a
function to a client component.

### Mutations and server actions

In a client component, use `startMutation()` as [everywhere else](mutations.md). In a server action,
run the mutation on the request's api:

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

Two things happen after the action:

1. `revalidatePath()` renders the server components again.
2. `api.accept(result)` updates every query in the tab that shows the returned object.

`accept` finds objects by `__typename` and `id`, so return both. If your config uses other key
fields, pass them as `{ keyFields, keys }`. It does not write a list of objects, such as a todo's
tags. Ask the queries again for that:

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

### Preact

Preact has no server components and no `<Hydrate>`. Render on the server with urql's `ssrExchange`:

1. Render with `renderToStringAsync` from `preact-render-to-string`. It waits for every
   `startQuery()`.
2. Send `ssr.extractData()` with the HTML.
3. In the browser, call `hydrate()` with a client that has
   `ssrExchange({ isClient: true, initialState })`. The first render sends no request.

For live queries, `await api.preload(definition, arg)` before you render.

## Signed-in apps

Use two apis and keep them apart: one made per request from the visitor's session, and one with the
server's own credentials for pages that are the same for everyone.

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

`src/visitor-api.ts` takes the place of `src/api.ts`. Its `getApi` is async: `await getApi()`.
Reading `cookies()` makes the route dynamic.

### What each option does

**`fetchOptions`** holds the visitor's token. It stays on the server. The browser's client gets only
`url`, `preferGetMethod` and `requestPolicy`.

**`clientComponentsAsVisitor: true`** is for queries that only a client component starts. Next.js
renders client components on the server too, and with this flag their queries are sent as the
visitor. Without it they are sent anonymously: what your API refuses shows the `Suspense` fallback,
and the browser asks again.

**`session`** names the session the data belongs to. Use a random id stored with the session, never
the token or anything derived from it. Give the browser's client the same one:
`connect({ url, session })`. Data for one session is then never restored into another. Without it,
data that first arrives after a sign-in or sign-out is not restored, and its readers ask again.

**`preferGetMethod: false`** sends queries as POST. urql otherwise uses GET for short queries, and
their variables end up in the access logs of your server and proxies. Set it if a variable can hold a
token or other private data.

> **Never set `clientComponentsAsVisitor` on an api that uses the server's own token.** What client
> components fetch with it would be rendered into a page every visitor gets. `tactiql check` warns
> when a flagged `connect()` is at the top of a module or reads no `cookies()` or `headers()`
> (TACTIQL1270). It cannot tell whose token you pass.

### What the browser sends

The tab's client calls `url` with the browser's own cookies and nothing else. Your GraphQL route has
to read the session from the cookie as well as from a bearer token. If you use persisted operations,
check the session there too: an operation id is not a credential.

To send other headers from the browser, put your own client in a urql `Provider` above `<Hydrate>`.

### When the API refuses a session

`await api.fetch(...)` rejects with urql's `CombinedError`. Redirect from one helper that all server
fetches go through:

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

Do not call `redirect()` from a `fetch` option: it has to run outside urql.

### Signing out

Delete the cookie in a server action, then load the page in full with
`window.location.assign('/login')`. Until then, the tab's client still holds the member's data.

If the browser holds its own token, it can switch accounts without a full load. See
[Sign-in and sign-out](definitions.md#sign-in-and-sign-out-connectsignal). Set that signal only in the
browser: on the server, a module's signal is shared by all visitors.

### One api for public data

If the data is the same for every visitor, you can share one api on purpose with `shared: true`:

```ts
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql', shared: true });
```

Without `shared`, the same code is TACTIQL1186:

```ts error TACTIQL1186
// src/public-api.ts
import { connect } from './graphql';

export const publicApi = connect({ url: 'http://localhost:4000/graphql' });
```

`shared: true` is your promise that the options never vary by visitor. A shared api cannot also have
`clientComponentsAsVisitor`. In development, TactiQL reports some broken promises, such as
`fetchOptions` that change between requests. It cannot see a custom `fetch` that reads the request.

## Prerendered and cached pages

Pages built ahead of time (`generateStaticParams`, `revalidate`, `'use cache'`) are the same for
every visitor. Use the server's own api for them, without `clientComponentsAsVisitor` and without
`cookies()`.

Queries of client components on such a page are sent anonymously at build time. If the API refuses
them, the built HTML has the `Suspense` fallback and the browser asks with its own cookie. You can
leave the signed-in part to the browser altogether:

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

If no GraphQL server runs during `next build`, answer in the same process with a `fetch` of your own.
Use it only when `process.env.NEXT_PHASE === 'phase-production-build'`:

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

### With Cache Components

For `cacheComponents: true` in Next.js 16:

| Where you fetch | What happens |
| --- | --- |
| In a `'use cache'` component that renders its own `<Hydrate>` | The data is in the cached output. The browser asks nothing |
| In a `'use cache'` function, with `<Hydrate>` outside it | The data is not sent. A client component asks again, and needs a `<Suspense>` around it or the build stops |
| With the visitor's api, in a component inside `<Suspense>` that reads `cookies()` | The static shell has the fallback. The visitor's part renders at request time |
| With the visitor's api, in the static shell, a `'use cache'` or an `unstable_cache()` | Refused: the result would be served to every visitor |
| With the visitor's api, in `'use cache: private'` | Works as in a request. It is not stored in a server cache across requests |

To include the visitor's data in a prefetch (`<Link prefetch>`), fetch it inside
`'use cache: private'` with a `stale` of at least 30 seconds, such as `cacheLife({ stale: 60 })`. A
shorter one is left out of the prefetch (TACTIQL1271). A client component's query is included when you
call `void api.preload(definition, arg)` there, next to its `<Hydrate>`.

## Directive values from a cookie

If your schema has [operation directives](definitions.md#operation-directives) that depend on the
visitor, such as a country, keep the value in a cookie. The server reads it on each request and the
browser writes it. [`examples/next/e2e/countries`](../../examples/next/e2e/countries) is the full app.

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

Four things to get right:

- **Make the api per request**, with that visitor's values.
- **Give `<Hydrate directives>` the same values** the server's api was made with. With other values,
  every query asks once more.
- **When the visitor picks another value**, write the cookie and call `api.setDirectives()`. Queries
  on screen ask again. Server components keep the old value until the next navigation or
  `router.refresh()`. A link with `prefetch={true}` may have rendered with the old cookie.
- **Read the cookie in the page that uses it.** A page rendered at build time, or served from a cache,
  gives one visitor's values to everyone. A cached function cannot read cookies: pass the value as an
  argument.

## Without server components

Use `hydrationStream()` when your React app renders on the server itself, with
`renderToPipeableStream` or `renderToReadableStream`. It sends what each `<Hydrate>` fetched along
with the HTML, so the browser hydrates without a request. [`examples/ssr`](../../examples/ssr) is such
an app, and this is its server entry:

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

| | |
| --- | --- |
| `hydrationStream({ nonce })` | Makes the stream. `nonce` is for a Content Security Policy |
| `html.wrap(tree)` | The tree to render, with `<Hydrate>` in it |
| `html.into(writable)` | For `renderToPipeableStream`: `pipe(html.into(res))` |
| `html.transform` | For `renderToReadableStream`: `stream.pipeThrough(html.transform)` |

Render the same tree in the browser, with the tab's own api:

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

### What to get right

- **Make the api inside the request**, with the visitor's cookie or token. A client that already
  rendered another request throws, in development and production, so that no visitor gets another's
  data. That includes a client kept per session.
- **Send `Cache-Control: private, no-store`** on pages and responses that depend on the visitor's
  cookie.
- **Stop when the visitor leaves.** Pass an `AbortSignal` to `connect` and abort React's render, as
  above. A mutation that has started still completes.
- **For crawlers**, wait for `onAllReady` instead of `onShellReady`, so the whole page comes at once.
- **For [`<Later>`](later.md#a-slow-part-of-a-page)**, set `stream: true` on the server's api. Without
  it, each query is sent when it is complete.
- **Not `renderToString`.** It does not wait for queries, so the page has only `pending` states.

An api with `shared: true` may serve every request, for data that is the same for everyone. Its
`<Hydrate>` sends nothing, and the browser asks for what it shows.

### TanStack Start

Write your own server entry. Make an api per request in the router's `getRouter()` and give it to a
`<Hydrate>` in the root route:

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

### React Router

In framework mode, make the api in `app/entry.server.tsx`. Pass it through a context to the
`<Hydrate>` in the root route, and do the same in `entry.client.tsx`:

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
