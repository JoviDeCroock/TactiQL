# Worker

tactiql with no components: a report computed in a script, as it would be in a Worker, a cron
job or a server. It pages through every todo, fetches the open ones, watches them while it adds
one, and waits for the subscription's event. The runtime is `@tactiql/runtime` (no hooks), and the
server is graphql-js in the same process ([`src/server.ts`](src/server.ts)). Read it after
[todos](../todos): the same schema, outside React.

## Read these first

1. [`src/queries.ts`](src/queries.ts#L3-L7): two definitions at module level. Neither says what
   to select: each one's fields are what its readers read, in any module.
2. [`src/report.ts`](src/report.ts#L16-L57): `connect(client)` and every way to run an
   operation outside a component: an ad-hoc query per page
   ([`api.query`](src/report.ts#L25), whose `offset` and `pageSize` become variables),
   [`api.preload`](src/report.ts#L19) and [`api.fetch`](src/report.ts#L31-L32) of the
   definitions, [`api.watch`](src/report.ts#L38-L42) while a mutation runs, and a subscription
   read with [`for await`](src/report.ts#L46) (leaving the loop unsubscribes).
3. [`src/main.ts`](src/main.ts): the entry point, `report(createClient())`.

The definitions' queries, with what `report()` reads of them merged in:

<!-- $ tactiql print src/queries.ts -->
```graphql
# queries_todosByStatusQuery (query) in src/queries.ts
# id: f139f70d3b372a0cbeb46877c591435c1583ee1dbf18be39ccf55b30c51cb9cc
# $status: Status = $tactiql_param
# typenames: Todo
# merges report_todosByStatus from src/report.ts (report, what it reads from the definition todosByStatus) into queries_todosByStatusQuery
# merges report_todosByStatus_2 from src/report.ts (report, what it reads from the definition todosByStatus) into queries_todosByStatusQuery
query queries_todosByStatusQuery($status: Status) {
  todos_a805a53f: todos(status: $status) {
    __typename
    id  # key
    text
  }
}
# why each field: pnpm exec tactiql print queries_todosByStatusQuery --json --fields

# queries_viewerQuery (query) in src/queries.ts
# id: 04c4fde08b401b13bbc6ceb12ca2b81c070288c787bcabe4cec15f1f001ae926
# typenames: User
# merges report_viewer from src/report.ts (report, what it reads from the definition viewer) into queries_viewerQuery
query queries_viewerQuery {
  viewer {
    __typename
    id  # key
    name
  }
}
# why each field: pnpm exec tactiql print queries_viewerQuery --json --fields
```

`text` and `name` are read in another module, at the end of `report()`, from what `api.fetch`
resolved with; `tactiql why` follows them to the definitions:

<!-- $ tactiql why src/report.ts:56 -->
```text
src/report.ts:56:23: me.name
  selects User.name in fragment report_viewer (src/report.ts) at name
  in query queries_viewerQuery via report_viewer: data.viewer.name

src/report.ts:56:66: todo.text
  selects Todo.text in fragment report_todosByStatus (src/report.ts) at text
  in query queries_todosByStatusQuery via report_todosByStatus: data.todos_a805a53f.text
    unbounded todos
```

## Run it, and its test

```sh
pnpm install
pnpm --filter tactiql-example-worker check       # tactiql check
pnpm --filter tactiql-example-worker typecheck   # tsc --noEmit
pnpm exec vitest run examples/worker            # from the repository root
```

[`test/run.test.ts`](test/run.test.ts) compiles each file the way a bundler plugin does
(`Compiler.transform`, no Vite), strips the types and runs `src/main.js` under plain node with
the development guard on (a read of a field the compiler did not select throws), then checks
the summary it prints. There is no build: a Worker or a server would compile it with the
bundler plugin it already uses.
