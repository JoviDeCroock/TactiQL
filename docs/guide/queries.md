# Reading data

Start a query in the component that decides what to load, then read fields as plain properties. This
page covers what gets fetched, query arguments, loading and error states, and refetching.

On this page:

- [Queries](#queries): a list, a row, and the query they produce
- [The rules](#the-rules) the compiler follows
- [What a query argument may be](#what-a-query-argument-may-be)
- [Query options](#query-options): skip, poll, keep old data on screen, cache policy
- [Refetching](#refetching)
- [Errors](#errors): the first load, later failures, partial data

## Queries

Say you want the list from [Setup](setup.md#render-your-first-query) to show comments on demand.
Call `startQuery()` at the top level of the component, like any hook. It suspends while the first
result loads. Put a condition around the read of `comments`.

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });
  return <ul>{todos.map((todo) => (
    <li key={todo.id}>
      <TodoItem todo={todo} />
      {showComments && todo.comments({ first: 2 }).map((c) => c.body)}
    </li>
  ))}</ul>;
}
```

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <span>{todo.text}</span>;
}
```

Run `npx --no -- tactiql print TodoListQuery` in the app directory. The list and the row share one
request. A **fragment** is a named group of fields. The one at the bottom comes from `TodoItem`.

```graphql
query TodoListQuery($limit: Int, $showComments: Boolean!) {
  todos_10fafee0: todos(limit: $limit) {
    __typename
    comments_f42f3e5c: comments(first: 2) @include(if: $showComments) {
      __typename
      body
      id
    }
    id
    ...TodoItem_todo
  }
}

fragment TodoItem_todo on Todo {
  __typename
  id
  text
}
```

Names such as `todos_10fafee0` are GraphQL aliases. TactiQL uses them to tell calls with different
arguments apart. You keep writing `todo.comments({ first: 2 })`.

### Which fields get fetched?

**The fields your components read.** `todo.text` in the row puts `text` in the row's fragment. Add
`todo.status` there and every query that passes the row a todo fetches `status`. Remove the last
read and the field drops out.

**Fields behind a condition, when it holds.** `showComments` is a prop, so its value is known when
the query starts. GraphQL's `@include` skips `comments` when it is false.

**Fields behind a condition on the response, always.** With `todo.status === 'OPEN' && ...`, nobody
knows the status before the response arrives, so TactiQL requests the comments of every todo. To
load comments only for the row someone opens, [give the panel its own
query](costs.md#what-a-change-costs).

**A few fields for caching.** TactiQL adds `__typename`, and `id` on types that have one. That is
why each comment includes `id` although the code only reads `body`. The key fields are
[configurable](configuration.md#every-option).

To find the component that asked for a field, run
`npx --no -- tactiql print TodoListQuery --json --fields`. If TactiQL can't trace a read back to a
query, the build fails with the location and a suggested fix.

### Costs to know

- Giving one item of a list to a component fetches that component's fields for every item. With
  `todos.find(...)`, the object comes out of the list, so each item may be the one. When the schema
  fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  `tactiql diff` points it out when [a change adds such a cost](costs.md#what-a-change-costs).
- `todo.comments().length` fetches the id of every comment to count them. Use a count field when the
  schema has one, or set a limit: `todo.comments({ first: 10 })`.
- A condition the query cannot compute when it starts is left out, so its fields are fetched for
  every item. `tactiql check` notes it (TACTIQL1342). See [Guards the query keeps, and those it
  cannot](costs.md#guards-the-query-keeps-and-those-it-cannot).

## The rules

`tactiql codegen` turns your schema into a TypeScript module. `init`, the Vite plugin and the CLI
run it for you. Object types become interfaces, unions and interfaces become unions of their
concrete types, and fields with arguments become methods. The compiler then follows every read:

1. **Start from a query.** Data comes from `startQuery()`, from a mutation or subscription result,
   or from a parameter of the function you are in. You can name it, destructure it, map over it and
   pass it to callbacks. Each property you read adds a field.
2. **A parameter typed with a schema type is a fragment.** `{ todo }: { todo: Todo }` in `TodoItem`
   becomes the fragment `TodoItem_todo`. Passing data to that function, as JSX or as a call,
   includes the fragment in the query. `Todo | undefined` works too.
3. **A parameter typed by its fields works as well.** A component that takes `{ name: string }`
   accepts schema data or any plain object, and selects exactly the fields its type names.
4. **Fields with arguments are methods that take an object**: `todo.comments({ first: 2 })`. When
   all arguments are optional you can write `query.todos` or `query.todos({ limit: 5 })`.
5. **A condition around a read becomes `@include`** when it can be decided as the query starts.
   Otherwise the field is always fetched. This holds for `if`, `&&`, `||` and `?:`.
6. **Checking `__typename` narrows a union.** Reads after `node.__typename === 'User'` go into
   `... on User`.
7. **Data is the plain JSON response, and it is read-only.** Keep local state next to it:
   `{ ...todo, editing: true }`.

The [supported patterns](patterns.md) page lists the code you can rely on, and what to write in
place of code the compiler refuses. [Errors](errors.md#what-is-an-error-and-how-to-fix-it) lists
every diagnostic.

### Checks in development

In development, reading a field that is not in the response throws instead of returning `undefined`.
The message names the operation, the field and the path. This catches reads the compiler cannot see,
such as a cast through `any` or code outside the TypeScript project.

TactiQL also compares each argument at the read with the value the query started with, and throws
when they differ. This check runs in the Vite dev server, in Vitest, and where you set
`verify: true` ([Assumptions](costs.md#assumptions)).

Neither check is in a production build. `setRuntimeGuard(false)` from `@tactiql/runtime` turns both
off.

Development data is wrapped, and the browser cannot clone wrapped objects. TactiQL handles
`structuredClone`, `history.pushState`, IndexedDB and `postMessage` within a page. If you see
`DataCloneError: #<Object> could not be cloned` for a `postMessage` to an iframe or another window,
pass `unguarded(todo)` from `@tactiql/runtime`.

### Names of operations and fragments

An operation is named after its function, a fragment after its function and parameter. The
function's name comes after its file's name when the two differ: `Inbox` in `InboxScreen.tsx` is
`InboxScreen_InboxQuery`. When two files share a name, the directory is added: `src/users/List.tsx`
and `src/orders/List.tsx` become `users_List` and `orders_List`.

Adding such a second file therefore renames operations of the first, which changes their [persisted
ids](persisted.md). `tactiql diff` reports each one as `renamed:`. If you keep an [operations
snapshot](costs.md#what-a-change-costs), `tactiql check` says so too.

## What a query argument may be

An argument must be known when the query starts. You can use:

- literals, props, state and module constants;
- expressions over them: `onlyOpen ? 'OPEN' : null`, `page * size`, `filter.status`;
- the language's own conversions: `Number(limit)`, `Math.max(size, 1)`,
  `search.trim().toLowerCase()`.

`null` or `undefined` is fine for an optional argument. A `let` that is reassigned later is refused.

```tsx
// src/TodoPage.tsx
import { startQuery } from './graphql';

const PAGE_SIZE = 20;

export function TodoPage({ onlyOpen, page }: { onlyOpen: boolean; page: number }) {
  const todos = startQuery().todos({ status: onlyOpen ? 'OPEN' : null, limit: page * PAGE_SIZE });
  return todos.map((todo) => <p key={todo.id}>{todo.text}</p>);
}
```

```graphql
query TodoPageQuery($status: Status, $limit: Int) {
  todos_69f11702: todos(limit: $limit, status: $status) {
    id
    text
  }
}
```

A literal is written into the query. Anything else becomes a variable. To see which variable an
argument became, run `tactiql why <file>:<line>:<column>` on it.

When an argument changes, the component suspends again while the new data loads. To keep the old
data on screen meanwhile, see [Keeping data on screen](#keeping-data-on-screen).

### Compute other values before the query

A call to a function of your own is refused inside an argument (TACTIQL1004). So are calls such as
`params.get('q')` and `Math.random()`:

```tsx error TACTIQL1004
// src/Paged.tsx
import { startQuery } from './graphql';

const pageSize = (limit: string) => Math.max(Number(limit), 10);

export function Paged({ limit }: { limit: string }) {
  return startQuery().todos({ limit: pageSize(limit) }).length; // TACTIQL1004: compute it first
}
```

Call it first and pass the result:

```tsx
// src/Counted.tsx
import { startQuery } from './graphql';

const pageSize = (limit: string) => Math.max(Number(limit), 10);

export function Counted({ limit }: { limit: string }) {
  const count = pageSize(limit);
  return startQuery().todos({ limit: count }).length;
}
```

### Do not change a value after the query starts

The compiler reports a write between `startQuery()` and the read that uses the value:

```tsx error TACTIQL1004
// src/Bumped.tsx
import { startQuery } from './graphql';

export function Bumped({ filter }: { filter: { limit: number } }) {
  const q = startQuery();
  filter.limit++; // TACTIQL1004: changes what the argument reads after the query starts
  return q.todos({ limit: filter.limit }).length;
}
```

Compute the final value first, or change a copy. In your tests, the [development
check](#checks-in-development) catches changes the compiler cannot see.

### Arguments from the query's own data

`todo.id` cannot be an argument of the query that fetches `todo`. Pass it to a child component that
starts its own query.

### Arguments in a component that receives data

Such a component does not start the query, so its field arguments must be literals, its own props,
conversions or operators over those props, or values [every query can
compute](components.md#values-every-query-can-compute). See [Fragment
arguments](components.md#fragment-arguments).

## Query options

Pass options to `startQuery(options)`, or as the third argument of
`startPages(page, next, options)`.

| Option | `startQuery` | `startPages` | What it does |
| --- | --- | --- | --- |
| `keepPrevious` | yes | yes | Keeps the data on screen while new arguments load. See [Keeping data on screen](#keeping-data-on-screen) |
| `pollInterval` | yes | yes | Refetches every so many milliseconds. See [Polling](#polling) |
| `partial` | yes | yes | Shows data that came with errors. See [Partial data](#partial-data) |
| `requestPolicy` | yes | | `'cache-first'` (default), `'cache-and-network'` or `'network-only'`. See [Request policies](#request-policies) |
| `directives` | yes | yes | Values for this call's [operation directives](definitions.md#operation-directives) |

A [definition](definitions.md#queries-outside-components) takes the same options:
`startQuery(definition, arg, options)`.

### Not running a query

There is no `pause` option. Write the condition around the reads:

```tsx
// src/Profile.tsx
import { startQuery } from './graphql';

export function Profile({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  const viewer = signedIn ? query.viewer : null;
  return <p>{viewer ? viewer.name : 'Signed out'}</p>;
}
```

```graphql
query ProfileQuery($signedIn: Boolean!) {
  viewer @include(if: $signedIn) {
    id
    name
  }
}
```

When the conditions exclude every root field, nothing is sent and nothing suspends. `tactiql print`
shows when that is: `# not sent when !signedIn`. Turning the condition on is a first load, so it
suspends.

The condition must be known when the query starts. With a call such as
`isTokenValid() ? query.viewer : null` the query is always sent, and you get a warning
(TACTIQL1101). Compute the value into a variable before `startQuery()`.

### Polling

`startQuery({ pollInterval: 30_000 })` refetches every 30 seconds while the component is mounted and
the page is visible. A page that becomes visible after more than an interval refetches at once. A
poll that fails keeps the data on screen.

`startPages(page, next, { pollInterval })` asks for every loaded page again on each tick, and shows
them once all are in. It skips a tick while another request of the feed is running. A poll that
fails keeps the list and sets `feed.error`. The next tick tries again, or call `feed.retry()`.

### Keeping data on screen

With `keepPrevious: true`, the old results stay visible while a new search loads, without a Suspense
fallback. `isStale(query)` is `true` meanwhile.

```tsx
// src/SearchResults.tsx
import { isStale, startQuery } from './graphql';

export function SearchResults({ text }: { text: string }) {
  const query = startQuery({ keepPrevious: true });
  const results = query.search({ text });
  return (
    <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>
      {results.map((result) => <li key={result.id}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}
    </ul>
  );
}
```

This applies when an argument changes. When a condition around a read changes, the old data may lack
fields that the new render reads, so the component suspends.

`isRefreshing(query)` tells you that the data on screen is being asked for again:

```tsx
// src/RecentTodos.tsx
import { isRefreshing, isStale, refetch, startQuery } from './graphql';

export function RecentTodos({ limit }: { limit: number }) {
  const query = startQuery({ keepPrevious: true });
  const todos = query.todos({ limit });
  return (
    <section aria-busy={isRefreshing(query)}>
      <button onClick={() => void refetch(query)}>Refresh</button>
      {isRefreshing(query) && <small>Updating…</small>}
      <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

| | `isStale(query)` | `isRefreshing(query)` |
| --- | --- | --- |
| First load (the component suspends) | `false` | `false` |
| `limit` changed, old list still shown | `true` | `false` |
| Refresh clicked, or a mutation asked the query again | `false` | `true` |
| A poll is running | `false` | `false` |
| `loadMore()` on a feed | `false` | `false` (use `feed.loading`) |

Both take what `startQuery()` or `startPages()` returned. Data read from a query, such as a single
todo, is an error (TACTIQL1066). On the server and during hydration `isRefreshing` is `false`.

React's `useDeferredValue` and `startTransition` also keep the old screen while an argument changes
([patterns 6 and 7](patterns.md#patterns)). `keepPrevious` works in Preact too.

### Request policies

`requestPolicy` is urql's setting:

| Policy | What a mount does |
| --- | --- |
| `'cache-first'` (default) | Uses the cache when it has the data, otherwise asks the server |
| `'cache-and-network'` | Shows cached data and asks the server for fresh data |
| `'network-only'` | Asks the server |

A mount sends at most one request, whatever the policy. Server-rendered data counts as that request:
the first render in the browser uses it and does not fetch again. The policy applies from the next
request on.

If your client has no cache exchange, components that are mounted together and read the same query
share one request. After the last one unmounts, the next mount asks again.

## Refetching

Call `refetch(query)` from an event handler or an effect:

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';

export function Inbox({ onRefreshed }: { onRefreshed: () => void }) {
  const query = startQuery({ requestPolicy: 'cache-and-network' });
  const todos = query.todos({ limit: 5 });
  const refresh = () => refetch(query).then(onRefreshed, () => alert('The inbox could not refresh. Try again in a moment.'));
  return (
    <section>
      <button onClick={refresh}>Refresh</button>
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

The data stays on screen while the request runs. The promise resolves once fresh data is in, and
rejects when the request fails, in which case the last good data stays.

- `refetch()` takes what `startQuery()` or `startPages()` returned, or what a hook returned of it. A
  child cannot refetch from a todo it was given (TACTIQL1066): pass it an `onRefresh` prop.
- The fresh data arrives with the next render. After `await refetch(query)`, the variable `query`
  still holds the data of the render that made the call.
- Every mounted component that started this query gets the fresh data.
- It asks the network by default. Pass `{ requestPolicy: 'cache-and-network' }` to change that.

**You rarely need it after a mutation.** Mounted queries that show what the mutation returned are
updated from its result or asked again automatically. See [What a mutation asks
again](cache.md#what-a-mutation-asks-again).

**Requests are shared.** A refetch joins a request for the same data that is already on its way. The
exception is a request sent before your last mutation: then the refetch sends its own, so
`await mutation(...)` followed by `await refetch(query)` shows data from after the mutation.

## Errors

When a first load fails, the component has nothing to show, so it throws. `QueryBoundary` from the
generated module catches the error and also shows the loading state. It is `Suspense` and an error
boundary in one:

```tsx
// src/InboxScreen.tsx
import { QueryBoundary, startQuery } from './graphql';

function Inbox() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function InboxScreen() {
  return (
    <QueryBoundary pending={<p>Loading…</p>} fallback={(_error, retry) => <p>The inbox could not load. <button onClick={retry}>Try again</button></p>}>
      <Inbox />
    </QueryBoundary>
  );
}
```

`pending` shows while a query below loads for the first time. `fallback` is an element or a function
of the error and `retry`. Calling `retry` renders the children again and asks the server once more
for the queries that failed. Nothing is sent while the error shows. Nest a boundary around a part of
the page to keep its failures there.

A first load is also one whose argument changed, or a feed's first page. It throws on a network
error and on any GraphQL error, even when some data came along. To show that data, see [Partial
data](#partial-data).

**Later failures never throw.** When a refetch or an extra page fails, the data stays on screen.
`refetch` rejects, and a feed sets `feed.error`, which `feed.retry()` tries again.

### What to show a user

`error.message` is written for developers: it names the operation and the failing path. Show your
own text, and take details from the error's fields:

| Error | From | Fields |
| --- | --- | --- |
| `QueryError` | A first load, a `<Later>` part, `refetch` | `errors` (each with `message`, `path`, `extensions`), `operation`, and `networkError` when the request itself failed |
| `FeedError` | `feed.error` | As `QueryError`, plus `during`: what the feed was doing |
| urql's `CombinedError` | A mutation | `graphQLErrors`, `networkError` |

`QueryBoundary` catches every error below it, including a bug in a component.
`error instanceof QueryError` tells them apart. Import `QueryError` from `@tactiql/runtime/react` or
`/preact`.

### Partial data

A server can answer with data and errors together. With `partial: true` the query shows what
arrived. The failed fields are `null` where the schema allows it, and `errorsOf(query)` lists the
errors:

```tsx
// src/Authors.tsx
import { errorsOf, startQuery } from './graphql';

export function Authors() {
  const query = startQuery({ partial: true });
  const todos = query.todos({ limit: 5 });
  const errors = errorsOf(query);
  return (
    <section>
      {errors.length > 0 && <p>Could not load {errors.map((error) => error.path?.join('.')).join(', ')}</p>}
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.author.name}</li>)}</ul>
    </section>
  );
}
```

`error.path` uses the schema's field names, such as `['todos', 0, 'text']`. For a feed, write
`startPages(page, next, { partial: true })`. Without `partial: true`, calling `errorsOf` is an error
(TACTIQL1100), because such a query never shows data that came with errors.

## Details

**A component your list compares with `memo`.** A field read only in the comparison function does
not go into the fragment. Compare the object (`before.todo === after.todo`), or pass the field as a
prop of its own, such as `authorId={todo.author?.id}`.

**An argument that is a whole object.** A method also takes a value whose type has only the field's
arguments: `query.repository(repo)` with `repo: { owner: string; name: string }`. Spreading works
too: `{ ...paging, offset: 1 }`.

**Conversions that can throw.** `price.toFixed(digits)`, `encodeURIComponent(text)` and
`BigInt(text)` are refused (TACTIQL1015) when code between `startQuery()` and the read could throw
first. Compute the value before `startQuery()`.

**A search box in Preact.** To send a new search while an earlier one is still loading, put a
`QueryBoundary` above the component. Preact's own `<Suspense>` waits for the first request before it
renders the new props.

**When a failed first load is retried.** The failure is kept until `retry`, a user's click, key
press, form submit or navigation, or about a second after the failed render. Until then, components
that ask for the same data get the same error and send nothing.

**Late answers.** An answer to an older request never replaces a newer one on screen or in the
cache. A client made by `connect(options)` does this. For a client of your own, see [Coming from
urql and Graphcache](adopting.md#coming-from-urql-and-graphcache).

**Refreshing server-rendered data.** With `staleWhileRevalidate` on urql's `ssrExchange`, data
restored from the HTML is asked for once more after hydration, one request per query and variables.

**Empty responses.** A response with neither data nor errors (`{ "data": null }`) counts as a
failure everywhere.

**`refetch` and friends on a scalar result.** `refetch`, `errorsOf`, `isStale` and `isRefreshing`
work on a definition that returns a string, a number or an array when you call them on the `const`
declared with `startQuery(definition)`. After passing such a value through a prop or a hook, they
are refused (TACTIQL1161).

---

Next: [Sharing data between components](components.md) · [All guides](README.md)
