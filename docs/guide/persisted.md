# Persisted operations

Send a short id instead of the query text, and let your server refuse any query your app did not
build. Every operation has an id, the SHA-256 of its document. The same reads always give the same
id.

## Send ids instead of documents

1. Add `persisted` to your config:

   ```ts fragment
   // tactiql.config.ts
   export default defineConfig({
     // Keep schema, tsconfig and the rest.
     persisted: { manifest: 'persisted-operations.json', stripDocuments: 'production' },
   });
   ```

2. Build the app. The build writes the manifest, a JSON file of `{ id: document }`.
3. Load the manifest on your server and look up each request's `documentId`
   ([sample](#answer-ids-on-your-server)).
4. Deploy the server's manifest before the client. Keep the old ids for clients that are still open.

`stripDocuments` removes the query text from the compiled modules. The client then sends a
`documentId` and no `query`, for queries, mutations and subscriptions alike.

| `stripDocuments` | Vite dev server | Development build | Production build |
| --- | --- | --- | --- |
| `false` (default) | text kept | text kept | text kept |
| `'production'` | text kept | text kept | text removed |
| `true` | text kept | text removed | text removed |

Prefer `'production'`. A build without the text runs only where `NODE_ENV` is `production`;
elsewhere the runtime throws, naming `NODE_ENV` and the fix.

What counts as a production build:

| Tool | Production when |
| --- | --- |
| Vite | `isProduction` is true, which is the default for `vite build`, SSR builds included |
| `@tactiql/unplugin` | its `production` option says so, else webpack's or Rspack's `mode`, esbuild's `define` of `process.env.NODE_ENV`, or `NODE_ENV` |
| `tactiql transform` | `NODE_ENV` is `production` |

### Send ids and keep the text

While the documents are kept, urql sends the text and no id. To send ids in development, or with
Graphcache, which needs the documents, put `@urql/exchange-persisted` before `fetchExchange`. It
sends the id, then the text when the server does not know the id.

```ts fragment
import { persistedExchange } from '@urql/exchange-persisted';
import { persistedHash } from '@tactiql/runtime';

const persisted = persistedExchange({ generateHash: persistedHash });
```

A server that checks that a text hashes to its id (automatic persisted queries) accepts TactiQL's
ids, by GET or POST.

## The manifest

The manifest holds every operation of the project, ordered by name. Each tool writes the same file:
`tactiql persist`, and every Vite, Rollup, Rolldown, esbuild, webpack, Rspack and Next.js build that
ends without errors. Operations in modules the build does not bundle are included.

- It goes to `persisted.manifest`, by default `persisted-operations.json`.
- When that path is inside the build's output directory or Vite's `public/`, Vite, Rollup and
  Rolldown write it into the output instead, at the same relative path.
- Vite's dev server writes none, because it keeps the documents.
- A build skips a module that has an error. `tactiql persist` refuses to write until it is fixed.

### Answer ids on your server

In production, run only the operations in the manifest. In development the client sends the query
text, so run that:

```ts fragment
// Your server's handler for POST /graphql
const production = process.env.NODE_ENV === 'production';
// Read once, when the server starts. Before the first build there is no manifest.
const manifest: Record<string, string> = production
  ? JSON.parse(readFileSync('persisted-operations.json', 'utf8'))
  : {};

const { documentId, query, variables } = await request.json();
const document = production ? manifest[documentId] : query;
if (!document) return Response.json({ errors: [{ message: 'PersistedQueryNotFound' }] });
return Response.json(await execute({ schema, document: parse(document), variableValues: variables }));
```

`execute` and `parse` come from `graphql`. By default the client sends short queries as GET, which a POST
handler doesn't see. Set `preferGetMethod: false` in `connect()`.

### In Next.js

`next build` also writes the manifest to `<distDir>/tactiql/persisted-operations.json`, and
`next dev` keeps that file up to date while you edit. `withTactiql()` sets
`process.env.TACTIQL_MANIFEST` to its path, relative to the project directory. A route can then answer
ids from the build that is running. If your pages are in `src/app/`, put the file at
`src/app/graphql/route.ts` and import your schema from `../../../schema`:

```ts fragment
// app/graphql/route.ts: answers operations sent by id from the build's own manifest. Queries come
// here because the client sends them as POST: connect({ url: '/graphql', preferGetMethod: false })
import { readFileSync } from 'node:fs';
import { execute, parse } from 'graphql';
import { schema } from '../../schema'; // your executable schema

export async function POST(request: Request) {
  const { documentId, query, variables } = await request.json();
  // Read per request: `next dev` rewrites it as you edit.
  const manifest: Record<string, string> = JSON.parse(readFileSync(process.env.TACTIQL_MANIFEST!, 'utf8'));
  // In production only ids from the manifest run. Query text is accepted in development only.
  const document = process.env.NODE_ENV === 'production' ? manifest[documentId] : (query ?? manifest[documentId]);
  if (!document) return Response.json({ errors: [{ message: 'PersistedQueryNotFound' }] });
  return Response.json(await execute({ schema, document: parse(document), variableValues: variables }));
}
```

**Send queries as POST.** By default the client sends short queries as GET, which this route doesn't
answer. Set `preferGetMethod: false` in every `connect()`, or also export a `GET` that reads `documentId`
and `variables` from the URL.

On every server, refuse an id that is not in the manifest. To keep older clients working, merge their manifests into the new one. Don't fall back to `query`: that
would run any query a client sends.

## A Grafast server

The manifest has the shape that `@grafserv/persisted` takes as `persistedOperations`. A Grafserv
server can then answer ids and refuse any other document. Gra*fast* plans an operation the first
time it runs and reuses the plan, so each operation of your app is planned once per server process.

```ts fragment
// graphile.config.ts: answer the build's operations by id
import { readFileSync } from 'node:fs';
import { PersistedPlugin } from '@grafserv/persisted';

const preset: GraphileConfig.Preset = {
  plugins: [PersistedPlugin],
  grafserv: {
    // `persisted.manifest` of tactiql.config.ts, written by the client's build
    persistedOperations: JSON.parse(readFileSync('persisted-operations.json', 'utf8')),
    // Stripped documents send `documentId`; `@urql/exchange-persisted` sends the hash extension.
    hashFromPayload: (request) => request.documentId ?? request.extensions?.persistedQuery?.sha256Hash,
    // The dev server sends document text: refuse it in production only.
    allowUnpersistedOperation: process.env.NODE_ENV !== 'production',
  },
};

export default preset;
```

The client must send ids: set `stripDocuments: 'production'`, or use `@urql/exchange-persisted` as
above. The server reads `persistedOperations` when it starts, so deploy it with the manifest of the
client it serves, and restart it when the manifest changes.

## Shorter documents

Set `optimizeQueries: true` to let the compiler shorten query text. It can merge a fragment that is
used once into its place and combine matching fields. It keeps the original where that would not be
shorter.

- This changes the ids of the shortened queries. Deploy the new manifest and keep the old ids.
- Mutations, subscriptions, `<Later>` queries, and operations with custom directives or native
  fragment arguments keep their documents.
- `tactiql print` still shows the named fragments, and the text that is sent when it is shorter
  (`sentDocument` with `--json`).
- Clients that send only ids gain nothing from it.

## Details

**Native fragment arguments.** With `fragmentArguments: 'native'`, the id is that of the native
document. Your server must serve it from the manifest. A server that registers the text a client
sends on a miss would store the inline document under that id.

---

Next: [Bundlers, Next.js and monorepos](bundlers.md) · [All guides](README.md)
