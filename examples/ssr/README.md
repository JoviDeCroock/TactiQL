# Server rendering with React, without a framework

A page rendered on the server by React's `renderToPipeableStream`, then hydrated in the browser.
There are no server components and no framework, only Vite and Node.js's `http`. A visitor signs
in by a cookie. The page has their name, the latest three todos with a toggle and comments that
come later (`<Later>`), and a feed loaded by "More". The server's render asks the GraphQL
endpoint once per query, as the visitor. The browser asks for nothing until a click: it hydrates
from what the server sent.

## Read these first

1. [`src/entry-server.tsx`](src/entry-server.tsx#L15-L19): the page for one request. Its api
   is made here, with the visitor's cookie, never at module level: a client kept between
   requests would answer this visitor from the cache of the last one. `hydrationStream()` throws
   when a request renders with a client another request rendered with.
   [`respond`](src/entry-server.tsx#L22-L62) pipes React's stream through `html.into(...)`,
   which writes the scripts `<Hydrate>` sends ahead of each flush of HTML. A crawler gets
   `onAllReady` instead of `onShellReady`: the whole page in one flush. A render that throws
   above every boundary is a 500, with nothing of the render in it.
2. [`src/App.tsx`](src/App.tsx#L10-L16): `Page`, the same tree on the server and in the browser.
   `<Hydrate api={api} url="/graphql">` sends what the server's api fetched to the browser. Its
   `url` is the browser's address of the endpoint (the server's is
   `http://127.0.0.1:…/graphql`).
3. [`src/entry-client.tsx`](src/entry-client.tsx#L6): the tab's api, `connect({ url: '/graphql' })`,
   and `hydrateRoot`.
4. [`Row`](src/App.tsx#L61-L76): the toggle (a mutation, after which the list and the feed are
   asked again), and the comments in `<Later>`. With `stream: true` on the server's api, the
   comments come in a part of their own (`@defer`). The page streams without them; their
   script and HTML follow when they arrive.

The latest todos' query, the comments deferred:

<!-- $ tactiql print queries_latestQuery -->
```graphql
# queries_latestQuery (query) in src/queries.ts
# id: 902ad0e29612a3be367ea17b98275a99a25af58ae9320c1143d81298dd92af3d
# typenames: Comment, Todo
# includes App_Comments_todo from src/App.tsx (Comments)
# merges App_Latest_latest from src/App.tsx (Latest, what it reads from the definition latest) into queries_latestQuery
# includes App_Row_todo from src/App.tsx (Row)
query queries_latestQuery {
  todos_63f06fd0: todos(limit: 3) {
    __typename
    id
    ...App_Row_todo
  }
}

fragment App_Comments_todo on Todo {
  __typename
  comments_f42f3e5c: comments(first: 2) {
    __typename
    body
    id  # key
  }
  id
}

fragment App_Row_todo on Todo {
  __typename
  id
  status
  text
  ...App_Comments_todo @defer(label: "App_Row_Comments")
}
# why each field: pnpm exec tactiql print queries_latestQuery --json --fields
# <Later> App_Row_Comments: a retry asks the whole query: the part is in each item of todos_63f06fd0
```

`tactiql why` on the comments' read says which part they arrive with:

<!-- $ tactiql why src/App.tsx:79 -->
```text
src/App.tsx:79:43: todo.comments
  selects Todo.comments in fragment App_Comments_todo (src/App.tsx) at comments_f42f3e5c
  in query queries_latestQuery via App_Latest_latest → App_Row_todo → App_Comments_todo: data.todos_63f06fd0.comments_f42f3e5c
    up to 3 todos · up to 2 comments each · at most 6
    sent with first: 2
    arrives with part App_Row_Comments (<Later>), after the first part

src/App.tsx:79:91: comment.body
  selects Comment.body in fragment App_Comments_todo (src/App.tsx) at comments_f42f3e5c.body
  in query queries_latestQuery via App_Latest_latest → App_Row_todo → App_Comments_todo: data.todos_63f06fd0.comments_f42f3e5c.body
    up to 3 todos · up to 2 comments each · at most 6
    arrives with part App_Row_Comments (<Later>), after the first part
```

Then [`server/index.ts`](server/index.ts#L45-L111): in development Vite renders the entry
(`ssrLoadModule`), in production the built one. `/sign-in?name=ada` and `/sign-out` set the
cookie. [`server/graphql.ts`](server/graphql.ts#L73-L103) is the endpoint. It answers `@defer`
in parts and logs who asked: the server's render or the browser.

## Run it, and its tests

```sh
pnpm install
pnpm --filter tactiql-example-ssr dev        # http://localhost:5173, then /sign-in?name=ada
pnpm --filter tactiql-example-ssr build      # the client, and the server's entry
pnpm --filter tactiql-example-ssr start      # the build, in production
pnpm --filter tactiql-example-ssr check      # tactiql check
pnpm exec vitest run examples/ssr/test/ssr.test.ts   # from the repository's root
```

[`test/ssr.test.ts`](test/ssr.test.ts) builds the app, serves it, and loads its pages in
happy-dom's browser. It counts what the server and the browser asked the endpoint:

- a signed-in page: three requests from the server, as the visitor, and none from the browser;
  then the toggle and "More" ask for what they need;
- the comments stream after the rest of the page, their script ahead of their HTML; a crawler
  gets everything in one flush;
- after signing out, and with two visitors at once, a page holds nothing of another visitor;
- a todo's text with `</script>` and U+2028 reaches the page as it is and runs nothing;
- what not to do ([`test/mistakes.tsx`](test/mistakes.tsx)): an api made once for every request.
  Under the boundaries, the second visitor's render throws there. Each throw is reported, the
  HTML holds nothing of the first visitor, and the browser renders those parts with its own
  requests, as the second visitor. Given to `<Hydrate>`, above every boundary, the second
  request is a 500.
