# Deferred parts on the server

Stream the HTML of a page that uses [`<Later>`](later.md), and answer `@defer` from a GraphQL server
of your own.

## Stream the HTML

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

## Answer `@defer` yourself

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

---

Next: [Testing](testing.md) · [All guides](README.md)
