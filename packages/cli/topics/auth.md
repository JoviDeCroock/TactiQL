# nogql agents auth: sign-in, cookies, tokens and signed-in pages

Two kinds of api, kept apart. The visitor's: made per request from their session, flagged as theirs. The
server's own (a service token): for pages that are the same for every visitor, never flagged.

## Server components: the visitor's api and the server's

```tsx
// src/api.ts
import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from './graphql';

/** The visitor's: their session becomes the token of every request the server makes for them. */
export const getApi = cache(async () => {
  const token = (await cookies()).get('session')?.value;
  return connect({
    url: 'http://localhost:4000/graphql',
    preferGetMethod: false,
    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },
    clientComponentsAsVisitor: true,
  });
});

/** The server's own, for pages that are the same for every visitor: no flag, no cookies(). */
export const getServiceApi = cache(() =>
  connect({ url: 'http://localhost:4000/graphql', fetchOptions: { headers: { authorization: 'Bearer service-token' } } }),
);
```

- **Credentials stay on the server.** `fetchOptions`, `fetch` and `exchanges` never reach a page. The browser's
  client asks the `url` with the browser's own cookies and nothing else: the GraphQL route must read the session
  from the cookie as well as from a bearer token, and refuse an anonymous request.
- **The HTML pass.** Next.js renders client components on the server too; a `startQuery()` no server component
  fetched goes out from there. With `clientComponentsAsVisitor: true` it goes out with the api's options, as the
  visitor (`<Hydrate>` files them in the server's memory under a random handle; the page carries the handle only).
  Without the flag it is an anonymous visitor: what the API refuses renders as the `Suspense` fallback, the
  browser asks again, and development logs say so once per query. Or fetch it in the server component:
  `void api.preload(definition, arg)`.
- **Never the flag on an api with the server's own token**: what client components fetch would be rendered
  into a page every visitor gets. NOGQL1270 warns of a flagged `connect()` at a module's top level or in a
  function that neither reads `cookies()`/`headers()` nor takes a request; `<Hydrate>` refuses a flagged api
  where there is no visitor (a build, a static shell) and one given to two requests. Made or fetching inside
  `'use cache'` or `unstable_cache` (kept for every visitor) it throws: mark that `'use cache: private'`, which,
  like a runtime prefetch, renders for one visitor, so a flagged api renders there as the visitor.
- **An api of public data made once on purpose**: `connect({ url, shared: true })` (no NOGQL1186). Not inferred
  from an api without `fetchOptions`. `shared` and `clientComponentsAsVisitor` together throw.
- **A mutation as the member** is a server action whose api is made the same way (`await getApi()`).
- **Signing out**: a server action deletes the cookie, then `window.location.assign('/login')` loads the page in
  full, so the tab's client starts again, empty. A tab that holds its own token switches accounts without a
  load with `connect(signal)` (below).

## Prerendered pages

`generateStaticParams`, `revalidate`, a static shell and `'use cache'` are the same for every visitor: use the
server's api, without the flag and without `cookies()` (one `cookies()` in a layout makes every route under it
dynamic: give prerendered routes a route group whose layout reads none). Who is signed in is then the browser's
to ask, after hydration:

```tsx
// src/queries.ts
import { defineQuery } from './graphql';

export const me = defineQuery((query) => query.viewer);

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

While `next build` prerenders no GraphQL server may be listening: give the build an api whose `fetch` runs the
schema in the same process (`connect({ url, fetch, shared: true })`, used when `process.env.NEXT_PHASE ===
'phase-production-build'`).

## In the browser: `connect(signal)`

A tab's client changes with sign-in: none before, one per account after. Make the client a signal of the token
and give `connect()` the signal itself (`signals: true` in the config). Set the signal only in the browser: a
module the server runs never makes it (NOGQL1186), and `connect(session.value)` holds one client for good
(NOGQL1245).

```tsx
// src/session.ts
import { computed, signal } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from 'urql';
import { connect, defineQuery } from './graphql';

export const token = signal<string | null>(null);
/** A client per token: a new account starts with an empty cache. */
export const session = computed(() =>
  token.value ? new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange], fetchOptions: { headers: { authorization: `Bearer ${token.value}` } } }) : null,
);
export const api = connect(session);
export const viewer = defineQuery((query) => query.viewer);
export const me = api.live(viewer);

// src/App.tsx
import { Provider } from '@nogql/runtime/react';
import { me, session } from './session';

function Profile() {
  return <p>{me.data.value?.name}</p>;
}

/** Components run on the same client: the Provider gets the signal's value. */
export function App() {
  const client = session.value;
  return client ? <Provider value={client}><Profile /></Provider> : <p>Signed out</p>;
}
```

- At a change nothing of the last client shows: `data` is `undefined`, `loading` is `true` while something reads
  it (`false` for `null`: nothing is sent). A `fetch`/`query` on its way rejects with `AbortError`; a mutation
  on its way settles on its own client. `preload` while the client is `null` sends nothing.
- `requestLog` says `client` for the first request of the new one. `examples/session` has one test per rule.
- A `<Hydrate>` under another client than the tab's last one had (a client remade for the same account too) restores
  nothing naming no session; its readers ask. `connect({ session: opaqueId })`, both sides, restores the new one's own.
