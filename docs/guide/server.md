# Server rendering

Fetch in React server components and hydrate in the browser without asking twice.

- [Server components](#server-components): fetch a page, keep parts of it live, run mutations
- [Prerendered and cached pages](#prerendered-and-cached-pages)

Two related pages: [Signed-in apps](signed-in.md) sends the visitor's session, and
[Rendering without server components](ssr.md) covers Vite, TanStack Start, React Router and Preact.

## Server components

A server component awaits a query and passes the data down as props. A client component that needs
live data runs the same query itself, and `<Hydrate>` gives it what the server already fetched.

Set `serverComponents: true` in `tactiql.config.ts`. In Next.js, also wrap your Next config in
[`withTactiql()`](bundlers.md#nextjs). [`examples/next`](../../examples/next) is a complete app.

The paths are those of a new `create-next-app`: pages in `app/`, and TactiQL's files in `src/`. If your
pages are in `src/app/`, leave `src/` out of every import: `'../../../api'`, `'../../../graphql'` and
so on.

```tsx
// src/api.ts
import { cache } from 'react';
import { connect } from './graphql';

// One client per request: React's cache() keeps it for the request's render.
export const getApi = cache(() => connect({ url: 'http://localhost:4000/graphql' }));

// src/queries.ts
import { defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));

// app/todos/[id]/page.tsx
import { Hydrate } from '@tactiql/runtime/react';
import { connection } from 'next/server';
import { getApi } from '../../../src/api';
import { QueryBoundary } from '../../../src/graphql';
import { todo } from '../../../src/queries';
import { Author } from './Author';
import { Status } from './Status';

export default async function TodoPage({ params }: { params: Promise<{ id: string }> }) {
  await connection(); // fetch per request, not at build time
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

// app/todos/[id]/loading.tsx
export default function Loading() {
  return <p>Loading…</p>;
}

// app/todos/[id]/Author.tsx
'use client';
import type { Todo } from '../../../src/graphql';

export function Author({ todo }: { todo: Todo }) {
  return <p>by {todo.author.name}</p>;
}

// app/todos/[id]/Status.tsx
'use client';
import { startMutation, startQuery, useAction } from '../../../src/graphql';
import { todo } from '../../../src/queries';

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
run the mutation on the request's api. Render the button that calls it below a `<Hydrate>`, which gives
`useClient()` its client:

```tsx
// app/actions.ts
'use server';
import { revalidatePath } from 'next/cache';
import { getApi } from '../src/api';

export async function toggle(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  revalidatePath(`/todos/${id}`);
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}

// app/ToggleButton.tsx
'use client';
import { useClient } from 'urql';
import { connect } from '../src/graphql';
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

---

Next: [Signed-in apps](signed-in.md) · [All guides](README.md)
