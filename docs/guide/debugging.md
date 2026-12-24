# Why did it fetch?

Find out why your app sent a request, and what to change so that it doesn't.

## Log every request

`requestLog(client)` records every operation your app starts on a client, and the reason for it. To
see them in the browser's console, add this below `connect()` in your entry point:

```ts fragment
import { requestLog } from '@tactiql/runtime/testing';

if (import.meta.env.DEV) requestLog(api.client, console.log);
```

`import.meta.env` is Vite's. With Next.js, webpack or another bundler, write
`if (process.env.NODE_ENV !== 'production')`.

Each line names an operation and, in parentheses, [the reason it was sent](#find-the-reason).

### In a test

Here a test client deletes a todo that is on screen. `log.sent` has the requests that caused:

```ts
// src/whyFetched.test.ts
import { requestLog } from '@tactiql/runtime/testing';
import { connect, defineQuery, type Status } from './graphql';
import { defineFixture, mockClient } from './graphql.testing';

const openTodos = defineQuery((query) => query.todos({ limit: 10 }));
const todos = [{ id: 't1', text: 'Write', status: 'OPEN' as Status }];
const fixture = defineFixture({
  query: { todos: () => todos },
  mutation: { deleteTodo: ({ id }) => todos.splice(todos.findIndex((todo) => todo.id === id), 1).length > 0 },
});

/** Deletes the todo a watched query shows; why each operation went to the network. */
export async function whyFetched() {
  const client = mockClient(fixture);
  const api = connect(client);
  const log = requestLog(client);
  const shown: number[] = [];
  let changed = () => {};
  const next = () => new Promise<void>((resolve) => (changed = resolve));
  const stop = api.watch(openTodos, (state) => {
    if (state.data) shown.push(state.data.length);
    changed();
  });
  while (shown.at(-1) !== 1) await next();
  // deleteTodo returns a Boolean: refetch names the type it changed.
  await api.mutation.deleteTodo({ id: 't1' }, { refetch: ['Todo'] });
  while (shown.at(-1) !== 0) await next();
  stop();
  return log.sent;
}
```

```text
$ log whyFetched
query whyFetched_openTodosQuery (call)
mutation deleteTodo (call)
query whyFetched_openTodosQuery (mutation: deleteTodo) after 2
```

Read the last line as: the query was asked again because of the mutation `deleteTodo`, which is
entry 2 of the log.

| | |
| --- | --- |
| `log.sent` | Lines for the operations that went to the network. Use this in assertions |
| `log.lines` | Lines for all of them. A line ends in `[cache]`, `[cancelled]` or `[superseded]` when its answer did not come from the network or was not shown |
| `log.clear()` | Forgets the entries so far. Numbering starts at 1 again |
| `log.stop()` | Stops listening |
| `requestLog(client, console.log)` | Prints each line as it happens |

## Find the reason

The reason is the word in parentheses. Look it up to see what to change:

| Reason | What started it | What to change |
| --- | --- | --- |
| `mount` | A component, hook, live query or subscription mounted | Move the query to a parent that stays mounted, or use `keepPrevious` |
| `arguments` | Its variables changed. `cause.variables` names them | Keep arguments stable: no new object or `Date.now()` on each render |
| `directives` | `api.setDirectives()` changed a value the operation is sent with | Nothing: its results were for the old value |
| `client` | The client of `connect(signal)` changed, as on sign-in | Nothing. `api.preload` on sign-in starts it sooner |
| `call` | Your code called `api.fetch`, `api.query`, `api.preload`, `api.watch`, `api.subscription` or a mutation | Call it less often, or read the data from a query that has it |
| `refetch` | `refetch()`, a boundary's retry, or `pollInterval` | Remove the call, or poll less often |
| `part` | The retry of a [`<Later>`](later.md#a-slow-part-of-a-page) part that failed | Find why the part fails. Its fallback has the error |
| `mutation` | A mutation's result. `cause.rule` says which [cache rule](cache.md#what-a-mutation-asks-again) applied, such as `list of Todo` | Return the fields the query shows, or narrow the `refetch` option |
| `subscription` | The `refetch` option of a subscription | Narrow that option |
| `page` | `loadMore()` or `loadPrevious()` | Load fewer or larger pages |
| `consistency` | A feed asked for a page again so that its pages fit together | Update items in place instead of asking the list again. Page by cursor where rows are removed |
| `stale` | Shown data was older than a mutation, came from `cache-and-network`, was restored from the server with `staleWhileRevalidate`, or was dropped by Graphcache | Use `cache-first` where cached data is good enough, and drop `staleWhileRevalidate` where the server's data is fresh enough |
| `cache` | urql's cache asked by itself, for a reason TactiQL cannot see | Check Graphcache's `updates` and `keys` |

## Details

**Entries as objects.** The log is an array of `{ id, kind, operation, variables, reason, cause?, after?,
outcome?, detail? }`. `outcome` is `network`, `cache`, `failed`, `cancelled` (nothing needed the
answer any more) or `superseded` (a newer answer was already shown). A mutation's entry lists in
`skipped` the queries it did not have to ask. The text in `detail` can change between versions.

**In production**, every operation carries its reason in `operation.context.tactiql`, without the
variables. A urql exchange can read it, for example to send it to your server's logs.

Under urql's document cache, a query that mounts where a screen left is answered with what that
screen showed (see [The cache](cache.md#coming-back-to-a-screen)). Its line ends in `[cache: kept]`, or
in `[cache: kept, 2 patches]` when later changes were applied to it.

---

Next: [Costs](costs.md) · [All guides](README.md)
