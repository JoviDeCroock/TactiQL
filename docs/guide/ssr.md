# Rendering without server components

Render a React or Preact app to HTML on your own server and hydrate it without asking for the data
again. For React server components, see [Server rendering](server.md).

On this page:

- [Your own server](#your-own-server), and [what to get right](#what-to-get-right)
- [TanStack Start](#tanstack-start)
- [React Router](#react-router)
- [Preact](#preact)

## Your own server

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

## What to get right

- **Make the api inside the request**, with the visitor's cookie or token. A client that already
  rendered another request throws, in development and production, so that no visitor gets another's
  data. That includes a client kept per session.
- **Send `Cache-Control: private, no-store`** on pages and responses that depend on the visitor's
  cookie.
- **Stop when the visitor leaves.** Pass an `AbortSignal` to `connect` and abort React's render, as
  above. A mutation that has started still completes.
- **For crawlers**, wait for `onAllReady` instead of `onShellReady`, so the whole page comes at once.
- **For [`<Later>`](later-server.md#stream-the-html)**, set `stream: true` on the server's api. Without
  it, each query is sent when it is complete.
- **Not `renderToString`.** It does not wait for queries, so the page has only `pending` states.

An api with `shared: true` may serve every request, for data that is the same for everyone. Its
`<Hydrate>` sends nothing, and the browser asks for what it shows.

## TanStack Start

Set TactiQL up [as on Vite](setup.md#setup). `init` adds `tactiql()` to the plugins next to
`tanstackStart()`. Then add these files:

```tsx fragment
// src/api.ts
import { createIsomorphicFn } from '@tanstack/react-start';
import { getRequestHeader } from '@tanstack/react-start/server';
import { connect } from './graphql';

// The server needs your API's full address, and sends this visitor's cookie on.
export const createApi = createIsomorphicFn()
  .server(() => connect({
    url: 'http://localhost:4000/graphql',
    fetchOptions: { headers: { cookie: getRequestHeader('cookie') ?? '' } },
    stream: true,
  }))
  .client(() => connect({ url: '/graphql' }));

// src/router.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { createRouter } from '@tanstack/react-router';
import { createApi } from './api';
import { routeTree } from './routeTree.gen';

export function getRouter() {
  const api = createApi();
  return createRouter({
    routeTree,
    InnerWrap: ({ children }) => <Hydrate api={api} url="/graphql">{children}</Hydrate>,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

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

The browser asks `/graphql` on your site's own address, so that it sends the cookie too. If your API runs
elsewhere, forward that path to it. In development, add this to `vite.config.ts`:

```ts fragment
server: { proxy: { '/graphql': 'http://localhost:4000' } },
```

`getRouter()` runs once per request on the server, so each visitor gets an api of their own.

Render your screens from the routes:

```tsx fragment
// src/routes/index.tsx
import { createFileRoute } from '@tanstack/react-router';
import { QueryRoot } from '../QueryRoot';
import { TodoList } from '../TodoList';

export const Route = createFileRoute('/')({ component: () => <QueryRoot><TodoList /></QueryRoot> });
```

**On version 0.1.0**, keep components that read data out of route files, like `TodoList` here, and do not
type the router's context with `Api`. TactiQL 0.1.0 does not compile a component in a route file, and the
page fails with "startQuery() reached the runtime without being compiled". With `Api` in the context, the
generated route tree fails with TACTIQL1160. Later versions have neither limit.

## React Router

These steps are for framework mode. Set TactiQL up [as on Vite](setup.md#setup). The app's code is in
`app/`, so set `output: 'app/graphql.ts'` in `tactiql.config.ts`, and move `graphql.ts`,
`graphql.testing.ts` and `QueryRoot.tsx` from `src/` to `app/`.

Run `npx react-router reveal` to get the two entry files. Then pass the api through a context:

```tsx fragment
// app/api.ts
import { createContext } from 'react';
import type { Api } from './graphql';

export const ApiContext = createContext<Api | null>(null);

// app/root.tsx: keep the rest of the file
import { Hydrate } from '@tactiql/runtime/react';
import { use } from 'react';
import { ApiContext } from './api';

export default function App() {
  return <Hydrate api={use(ApiContext)!} url="/graphql"><Outlet /></Hydrate>;
}

// app/entry.client.tsx
import { startTransition, StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { HydratedRouter } from 'react-router/dom';
import { ApiContext } from './api';
import { connect } from './graphql';

const api = connect({ url: '/graphql' });

startTransition(() => {
  hydrateRoot(document, <StrictMode><ApiContext value={api}><HydratedRouter /></ApiContext></StrictMode>);
});
```

Replace `app/entry.server.tsx`. It makes the api for the request and sends what `<Hydrate>` fetched along
with the HTML:

```tsx fragment
// app/entry.server.tsx
import { PassThrough } from 'node:stream';
import { createReadableStreamFromReadable } from '@react-router/node';
import { hydrationStream } from '@tactiql/runtime/react';
import { isbot } from 'isbot';
import { renderToPipeableStream } from 'react-dom/server';
import { type EntryContext, ServerRouter } from 'react-router';
import { ApiContext } from './api';
import { connect } from './graphql';

export default function handleRequest(request: Request, status: number, headers: Headers, routerContext: EntryContext) {
  // An api for this request alone, with the visitor's cookie.
  const api = connect({
    url: 'http://localhost:4000/graphql', // the server needs the full address
    fetchOptions: { headers: { cookie: request.headers.get('cookie') ?? '' } },
    signal: request.signal,
    stream: true,
  });
  const html = hydrationStream();
  const page = html.wrap(<ApiContext value={api}><ServerRouter context={routerContext} url={request.url} /></ApiContext>);

  return new Promise<Response>((resolve, reject) => {
    const send = () => {
      const body = new PassThrough();
      headers.set('Content-Type', 'text/html');
      resolve(new Response(createReadableStreamFromReadable(body), { headers, status }));
      pipe(html.into(body));
    };
    // A crawler gets the whole page at once.
    const crawler = isbot(request.headers.get('user-agent') ?? '');
    const { pipe, abort } = renderToPipeableStream(page, {
      onShellReady: crawler ? undefined : send,
      onAllReady: crawler ? send : undefined,
      onShellError: reject,
      onError: (error) => console.error(error),
    });
    request.signal.addEventListener('abort', () => abort());
  });
}
```

This is for Node.js. On another host, keep the file that `reveal` wrote. Wrap its tree in `html.wrap()`
and send the stream through `html.transform`.

Render your screens from the routes:

```tsx fragment
// app/routes/home.tsx
import { QueryRoot } from '../QueryRoot';
import { TodoList } from '../TodoList';

export default function Home() {
  return <QueryRoot><TodoList /></QueryRoot>;
}
```

As with TanStack Start, the browser asks `/graphql` on your site's own address. Forward it to your API
if that runs elsewhere. In development, add
`server: { proxy: { '/graphql': 'http://localhost:4000' } }` to `vite.config.ts`.

## Preact

Preact has no server components and no `<Hydrate>`. Use urql's `ssrExchange` to carry the data from the
server to the browser. Install `preact-render-to-string`, and put the screen in an `App` that both
entries render:

```tsx fragment
// src/entry-server.tsx
import { afterCacheExchange } from '@tactiql/runtime';
import { Provider } from '@tactiql/runtime/preact';
import { cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { renderToStringAsync } from 'preact-render-to-string';
import { App } from './App';
import { connect } from './graphql';

// One api per request, with this visitor's cookie.
export async function render(cookie: string) {
  const ssr = ssrExchange({ isClient: false });
  const api = connect({
    url: 'http://localhost:4000/graphql',
    fetchOptions: { headers: { cookie } },
    exchanges: [cacheExchange, afterCacheExchange(), ssr, fetchExchange],
  });
  const html = await renderToStringAsync(<Provider value={api.client}><App /></Provider>);
  const data = JSON.stringify(ssr.extractData()).replaceAll('<', '\\u003c');
  return `<div id="app">${html}</div><script>window.__DATA__ = ${data}</script>`;
}

// src/entry-client.tsx
import { afterCacheExchange } from '@tactiql/runtime';
import { Provider } from '@tactiql/runtime/preact';
import { cacheExchange, fetchExchange, ssrExchange, type SSRData } from '@urql/core';
import { hydrate } from 'preact';
import { App } from './App';
import { connect } from './graphql';

const { __DATA__ } = window as unknown as { __DATA__: SSRData };
const ssr = ssrExchange({ isClient: true, initialState: __DATA__ });
const api = connect({ url: '/graphql', exchanges: [cacheExchange, afterCacheExchange(), ssr, fetchExchange] });

hydrate(<Provider value={api.client}><App /></Provider>, document.getElementById('app')!);
```

`renderToStringAsync` waits for every `startQuery()`, and the first render in the browser sends no
request. Put what `render()` returns in your page's `<body>`, before the script of the client entry.
Escaping `<` keeps text from your API from closing the script tag.

For [live queries](signals.md), `await api.preload(definition, arg)` before you render.

---

Next: [Deferred parts on the server](later-server.md) · [All guides](README.md)
