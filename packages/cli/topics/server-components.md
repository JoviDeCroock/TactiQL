# tactiql agents server-components: pages of server components with live client parts

For React server components (Next.js's app router). Set `serverComponents: true` in `tactiql.config.*`, and in
Next.js wrap `next.config.*` in `withTactiql()`. Preact has no server components and no `<Hydrate>`.

## The rules, in the order a page is built

1. **A definition** is the query both sides run: `defineQuery((query, id: string) => query.todo({ id }))`, a
   module-level `const` with an inline callback and one argument (TACTIQL1090 to TACTIQL1095). Its document holds
   what every reader reads, on the server and in client components.
2. **One api per request**: `cache(() => connect({ url, fetchOptions, session }))`; at a module's top level one cache
   serves every request (TACTIQL1186, `tactiql check --fix` wraps it). `fetchOptions`, `fetch`, `exchanges` stay on the server.
   `session` (signed-in apps): the session's random id, never the token, also in its browser client's `connect({ url,
   session })`; without it what arrives after a sign-in or sign-out cannot say whose it is, and is asked again.
3. **A server component awaits the definition**: `await getApi().fetch(definition, arg)`, and passes the data
   on as props. Props are a snapshot: what a client component reads of them is in the server's operation and
   never changes after the page rendered.
4. **`<Hydrate api={api}>`** around the client components sends the results the request's api fetched and
   preloaded (`void api.preload(definition, arg)` for one only client components read). Its children render
   with no request and do not suspend. `<Hydrate url="/graphql">`: the browser's address, when it differs.
5. **A live client component** (`'use client'`) runs the same definition: `startQuery(definition, arg)`. It
   updates after mutations and refetches; the server's copy does not.
6. **A feed** (`startPages()`) is a client component's, under `<Hydrate>`: Next.js's HTML pass fetches its first
   page and streams it in the HTML, so the browser does not ask again. A feed is no definition. A list that
   belongs to a definition's object (`startPages(todo, ...)`) has its first page in the definition's query.
7. **A mutation** from a client component: `startMutation()` with `useAction()` and `optimistic`
   (`tactiql agents mutations`). From a server action: `await getApi().mutation.toggleTodo({ id })`, then
   `revalidatePath()`, and return the changed object; the client component that called it hands the result to
   the tab's readers with `api.accept(result)` (`{ refetch: ['Todo'] }` also refetches what holds that type).
8. **What is an error**: a hook (`startQuery()`, `startMutation()`, ...) in a function the server runs: a route's
   export, a server action, or what a server component calls or renders without a `'use client'` module on
   the way (TACTIQL1185: put `'use client'` at the top of the module that calls the hook). A `QueryBoundary` in a
   server component takes a node as `fallback`, never a function.

## A page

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
import { connect, startMutation, startQuery, useAction } from '../../../graphql';
import { useClient } from 'urql';
import { toggleOnServer } from '../../actions';
import { todo } from '../../../queries';

export function Status({ id }: { id: string }) {
  const data = startQuery(todo, id);
  const mutation = startMutation();
  const api = connect(useClient());
  const [toggle, toggling] = useAction(async () => {
    await mutation.toggleTodo({ id }, { optimistic: { id, status: data?.status === 'DONE' ? 'OPEN' : 'DONE' } });
  });
  return (
    <>
      <button disabled={toggling} onClick={() => toggle()}>{data?.status}</button>
      <button onClick={async () => api.accept(await toggleOnServer(id))}>Toggle on the server</button>
    </>
  );
}

// src/app/actions.ts
'use server';
import { revalidatePath } from 'next/cache';
import { getApi } from '../api';

export async function toggleOnServer(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  revalidatePath(`/todos/${id}`);
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}
```

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { id status text ...Author_todo }
}

fragment Author_todo on Todo { author { id name } id }
```

`tactiql print queries_todoQuery` shows the readers merged into the definition (`# merges ... from Status`).

## Signed-in pages

The api above has no visitor. Cookies, a per-member api, the server's own token for public pages,
prerendering and `'use cache'`: `tactiql agents auth`. A part that may come later than the rest: `tactiql agents later-parts`.
