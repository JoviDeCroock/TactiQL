# Next.js

The todos schema in the Next.js app router, with its GraphQL endpoint as a route handler
([`src/app/graphql/route.ts`](src/app/graphql/route.ts)): server components that fetch and pass
data down, client components that read the same query live after `<Hydrate>` sends it, a
mutation shown at once, a server action whose result the tab's client accepts, a feed, an
inbox whose first page the server fetches, a streamed `Suspense` boundary, and a search over a
union. Read it after [todos](../todos/README.md).

## Read these first

1. [`src/app/todos/[id]/page.tsx`](src/app/todos/[id]/page.tsx#L12-L33): a server component.
   It awaits the definition `todoById` on the request's api ([`getApi()`](src/api.ts#L9-L15),
   one per request), hands the todo to [`TodoCard`](src/app/todos/[id]/TodoCard.tsx) (a server
   component whose reads are in the page's query), preloads the comments for a client
   component, and wraps the client components in `<Hydrate>`, which sends what the server
   fetched to the browser's client.
2. [`src/app/todos/[id]/LiveStatus.tsx`](src/app/todos/[id]/LiveStatus.tsx#L8-L26): a client
   component reading the same definition with `startQuery(todoById, id)`; no request in the
   browser, it was hydrated. Two ways to toggle: a [mutation](src/app/todos/[id]/LiveStatus.tsx#L13-L15)
   from the client with an optimistic value, under `useAction`, and a
   [server action](src/app/todos/[id]/LiveStatus.tsx#L17) whose result goes to the tab's
   client with `api.accept`.
3. [`src/app/actions.ts`](src/app/actions.ts#L10-L14): that action. The mutation runs on the
   server, `revalidatePath` renders the server components again, and it returns the object
   (`__typename`, `id`, `status`) for `api.accept`.

The definition's query: the page, the server components and the client component all read
from it (a test that reads it adds nothing: what the app fetches is what the app reads):

<!-- $ tactiql print queries_todoByIdQuery -->
```graphql
# queries_todoByIdQuery (query) in src/queries.ts
# id: 7b7b0fbced44eff24bcc43b527e090a3a5b8e13ed3cefad989a67f2f8195e786
# $id: ID! = $tactiql_param
# typenames: Todo, User
# includes Author_todo from src/app/todos/[id]/Author.tsx (Author)
# includes Avatar_user from src/app/todos/[id]/Avatar.tsx (Avatar)
# merges LiveStatus_todoById from src/app/todos/[id]/LiveStatus.tsx (LiveStatus, what it reads from the definition todoById) into queries_todoByIdQuery
# includes TodoCard_todo from src/app/todos/[id]/TodoCard.tsx (TodoCard)
# merges todos_id_page_TodoPage_todoById from src/app/todos/[id]/page.tsx (TodoPage, what it reads from the definition todoById) into queries_todoByIdQuery
query queries_todoByIdQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    __typename
    id  # key
    status
    ...TodoCard_todo
  }
}

fragment Author_todo on Todo {
  __typename
  author {
    __typename
    avatar_dc12a158: avatar(size: 32)
    id  # key
    name
  }
  id  # key
}

fragment Avatar_user_270c994c on User {
  __typename
  avatar_aef36af9: avatar(size: 24)
  id  # key
  name
}

fragment Avatar_user_b4b21394 on User {
  __typename
  avatar_8958ccf1: avatar(size: 64)
  id  # key
  name
}

fragment TodoCard_todo on Todo {
  __typename
  author {
    __typename
    id  # key
    ...Avatar_user_270c994c
    ...Avatar_user_b4b21394
  }
  id  # key
  text
  ...Author_todo
}
# why each field: pnpm exec tactiql print queries_todoByIdQuery --json --fields
```

`status` is read only in the browser, in a client component, yet it is in the query the server
sends:

<!-- $ tactiql why src/app/todos/[id]/LiveStatus.tsx:21 -->
```text
src/app/todos/[id]/LiveStatus.tsx:21:31: todo.status
  selects Todo.status in fragment LiveStatus_todoById (src/app/todos/[id]/LiveStatus.tsx) at status
  in query queries_todoByIdQuery via LiveStatus_todoById: data.todo_ddac779b.status
```

Then [`src/app/page.tsx`](src/app/page.tsx) (a list read on the server, and a client
[`Feed`](src/app/Feed.tsx) whose first page the page preloads with the request's api, so the
server's HTML pass asks nothing; later pages load in the browser, and a page that failed shows
Retry),
[`OpenTodos`](src/app/todos/[id]/OpenTodos.tsx) (a slow query streamed in its own `Suspense`
boundary), [`search/`](src/app/search) (a union of todos and people, narrowed in a client
component), and [`inbox/`](src/app/inbox): a feed definition (`inbox`, `definePages` in
[`queries.ts`](src/queries.ts)) whose first page [the page](src/app/inbox/page.tsx) fetches
with the request's api (`await api.preload(inbox)`; in a signed-in app, the member's), shown by
the client component [`Inbox`](src/app/inbox/Inbox.tsx) with "Load more" from the browser, while
[`Compose`](src/app/inbox/Compose.tsx), another client component, adds a todo that shows at the
top of the inbox at once (`insert: { into: feed }` on the same definition). Nothing is asked
again on load: not by the server's HTML pass, not by the browser. [`tactiql.config.ts`](tactiql.config.ts) turns on server components and persisted
operations (production builds send ids only).

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-next dev        # http://localhost:3000
pnpm --filter tactiql-example-next check      # tactiql check
pnpm --filter tactiql-example-next build      # next build (its type check covers test/ too)
pnpm --filter tactiql-example-next test       # the unit tests, on the fixture client
pnpm --filter tactiql-example-next test:e2e   # next dev and next start, heavy
```

- [`test/hydrate.test.tsx`](test/hydrate.test.tsx): the page with `<Hydrate>` on `mockClient()`:
  the server's api and the browser's client are each a fixture client, and the browser's takes
  what `<Hydrate>` sent without asking its fixture (the inbox's first page too).
- [`test/inbox.test.tsx`](test/inbox.test.tsx): the inbox's "Load more" and the new todo shown
  at its top while the mutation runs.
- [`test/screen.test.tsx`](test/screen.test.tsx): a feed, a live query and a mutation on one
  fixture client; `requestLog(client)` says what each click sends.
- [`test/client.test.tsx`](test/client.test.tsx), [`test/server.test.tsx`](test/server.test.tsx),
  [`test/actions.test.tsx`](test/actions.test.tsx): client components (a feed's failed page and
  its Retry among them), a server component awaited, a server action's mutation.
- [`e2e/next.test.ts`](e2e/next.test.ts): the app under `next dev` and `next build && next
  start`, with Turbopack and with webpack, its client bundle run in happy-dom: hydration,
  clicks, and what each page sends from the server and from the browser (for the inbox, its
  page one by the server only, in dev and in production). The file starts the run and names
  each describe; its tests are in [`e2e/next`](e2e/next), a module per subject.
- [`e2e/countries.test.ts`](e2e/countries.test.ts): a second app, [`e2e/countries`](e2e/countries)
  (a schema of its own whose prices depend on the country `@inContext` names, sent through the
  config's `operationDirectives`), under `next build && next start` with Turbopack and with
  webpack: two visitors in other countries at once each get their own prices, in the HTML and
  in their browser's later requests; `api.setDirectives()` in one browser changes that one only.
  The example's tsconfig leaves it out, and it sees nothing of the example's.
