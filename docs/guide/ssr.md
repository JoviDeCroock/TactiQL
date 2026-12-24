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

This is an outline: it shows where TactiQL goes in an app that already runs on TanStack Start. For a
complete app with every file, start from [`examples/ssr`](../../examples/ssr).

1. In `getRouter()`, make an api with `connect()` and put it in the router's context. `getRouter()` runs
   once per request, so each visitor gets an api of their own.
2. In the root route, render `<Hydrate api={api} url="/graphql">` around the `<Outlet />`.
3. Write your own server entry, which sends what `<Hydrate>` fetched along with the HTML:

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

## React Router

This too is an outline, for framework mode.

1. Make a React context for the api, `ApiContext`, and render
   `<Hydrate api={use(ApiContext)} url="/graphql">` around the `<Outlet />` in `app/root.tsx`.
2. In `app/entry.client.tsx`, wrap `<HydratedRouter />` in `<ApiContext value={connect({ url: '/graphql' })}>`.
3. In `app/entry.server.tsx`, make the api for the request. Run `npx react-router reveal` to get that
   file; `readyOption` and the parts left out here are in it:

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

## Preact

Preact has no server components and no `<Hydrate>`. Render on the server with urql's `ssrExchange`:

1. Render with `renderToStringAsync` from `preact-render-to-string`. It waits for every
   `startQuery()`.
2. Send `ssr.extractData()` with the HTML.
3. In the browser, call `hydrate()` with a client that has
   `ssrExchange({ isClient: true, initialState })`. The first render sends no request.

For live queries, `await api.preload(definition, arg)` before you render.

---

Next: [Deferred parts on the server](later-server.md) · [All guides](README.md)
