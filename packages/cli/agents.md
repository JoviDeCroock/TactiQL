# tactiql: guide for coding agents

This project fetches GraphQL data with tactiql: a compiler writes the queries from what the code reads. **Use it** for every read or write of the schema's data in a component: a new field on a screen, a list, a detail view, two types on one screen, a mutation. **Don't use it** for data the schema does not have (one call to another endpoint is less work with `fetch` or RPC; data many screens show belongs in the schema), to implement an API endpoint, or for state only the browser has. <!-- tactiql:run -->

## Topics: `tactiql agents <topic>` prints one, from the installed version (so always current); read it before the task

<!-- tactiql:topics -->

## Mental model

1. `startQuery()` (generated module, usually `src/graphql.ts`) returns the schema's `Query` type. Every
   property read on it, however far the value travels, is a field of the query of the function calling it.
2. Fields with arguments are methods: `user.avatar({ size: 24 })`; one non-null with only optional ones is also a property (`query.todos`).
3. A parameter typed with a schema type (`{ todo }: { todo: Todo }`, also `Todo | null`) is a fragment: passing
   data to it (a call or JSX) spreads its fields into the caller's query. What a callback prop reads
   (`onSelect={(t) => go(t.id)}`) is selected where the callee calls it.
4. A parameter typed structurally (`{ author }: { author: { name: string } }`) takes schema data and plain objects: it selects what its type names.
5. A function (a hook) may start a query and return its data: one operation, named after the hook, with what each caller reads (`tactiql why` names it).
6. `startMutation()` / `startSubscription()` return executors: each `mutation.addTodo({ ... })` call is an
   operation selecting what is read from its result (also when a hook returns it).
7. Arguments that are not literals become variables, computed where the query starts. Conditional reads
   (`show && todo.comments(...)`) become `@include`. Name a value to name its variable.
8. Data is read-only server data. Keep local state next to it: `{ ...todo, editing }`.
9. Never write GraphQL strings, `fetch` the schema's data, cast schema data to `any`, or edit `src/graphql.ts` (`tactiql codegen`).
10. Screens render under urql's `<Provider value={client}>`, inside a `<QueryBoundary>` (the `QueryRoot` that `tactiql init` wrote). The app's own client will do; a new one is `new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] })` from `@urql/core`.

## What a query argument may be

Allowed: literals, props and parameters (of a component or a hook), state (Preact signals' `.value`, set in handlers or effects), module
constants, expressions over them (`onlyOpen ? 'OPEN' : null`, `filter.status`; `null`/`undefined` if optional) and conversions (`Number(x)`, `text.trim()`).

Not allowed: other calls (`slugOf(x)`, `params.get('q')`, `Math.random()`, `Number(obj)`: `const s = slugOf(x)` before `startQuery()`;
a hook's parameter may be any value, `useInbox(useDeferredValue(x))`), query data (`todo.id` from the same query: start a second query in a
child that takes the id), and bindings reassigned later. Arguments and the conditions of a read are computed again
where the query starts: keep them stable and free of effects, and do not change what they read before the read
(change a copy); in development and tests tactiql checks every argument at the read and throws if it changed (Vitest
with the Vite plugin, else `verify: true`). In a component that receives data (a fragment), field arguments are
literals, its own props (literal defaults) and operators or conversions that cannot throw over them (`n * 2`, `Number(n)`), or values every query computes (pattern 8).
Two JSX sites passing different values onto one object (`<Chip size={24} />`, `<Card size={96} />`) compile: the later one
reads under keys of its own, passed in a hidden prop `$tactiql`, so destructure props or read them by property and pass them
by name (`<Inner {...props} />` is TACTIQL1012); other cases stay TACTIQL2005, whose help gives the cause's recipe. When an argument changes,
the query starts again: the component suspends and a `startPages()` list starts over; the option `keepPrevious:
true` keeps what is on screen until the new data is in (`isStale(query)`), like `useDeferredValue`.

## Patterns

Each pattern compiles as shown; documents are as `tactiql print` prints them, without `__typename`.

**1. A hook that owns a query, read by a list and a child component.**

```tsx
// src/useOpenTodos.ts
import { startQuery } from './graphql';
export function useOpenTodos(limit: number) {
  return startQuery().todos({ limit, status: 'OPEN' });
}

// src/OpenTodos.tsx
import { TodoRow } from './TodoRow';
import { useOpenTodos } from './useOpenTodos';
export function OpenTodos() {
  const todos = useOpenTodos(10);
  return <ul>{todos.map((todo) => <TodoRow key={todo.id} todo={todo} />)}</ul>;
}

// src/TodoRow.tsx
import type { Todo } from './graphql';
export function TodoRow({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

```graphql
query useOpenTodosQuery($limit: Int) {
  todos_27b4e5cb: todos(limit: $limit, status: OPEN) { id ...TodoRow_todo }
}
fragment TodoRow_todo on Todo { id text }
```

**2. A presentational component typed structurally**: it takes any object with a name.

```tsx
// src/AuthorBadge.tsx
export function AuthorBadge({ author }: { author: { name: string } }) {
  return <b>{author.name}</b>;
}

// src/CommentItem.tsx
import { AuthorBadge } from './AuthorBadge';
import type { Comment } from './graphql';
export function CommentItem({ comment }: { comment: Comment }) {
  return <p>{comment.body} <AuthorBadge author={comment.author} /></p>;
}
```

```graphql
fragment CommentItem_comment on Comment { author { id name } body id }
```

**3. Keep a selection as an id in state**, so it shows the current object after a refetch (state, a reducer's state or a ref its own component sets from its data is followed too, but keeps the object it was given; stores are not; context is: pattern 9).

```tsx
// src/TodoPicker.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function TodoPicker() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 20 });
  const selected = todos.find((todo) => todo.id === selectedId);
  const pick = todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>);
  return <div>{pick}<p>{selected ? selected.status : 'Pick a todo'}</p></div>;
}
```

```graphql
query TodoPickerQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

**4. A mutation that shows its result at once, and makes lists refresh.**

```tsx
// src/ToggleButton.tsx
import { startMutation, type Todo } from './graphql';
export function ToggleButton({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const next = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
  const toggle = () => mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  return <button onClick={toggle}>{next === 'DONE' ? 'Mark done' : 'Mark open'}</button>;
}
```

```graphql
mutation ToggleButton_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status } }
```

The result patches every query showing its objects; the queries of its types refetch (`refetch: false`: none,
`refetch: ['User']`: those; the document cache asks only those the patch cannot fill, `api.live`/`api.watch` too, and with `insert`/`remove` the list it names and what holds the removed object; `tactiql print <mutation>` says which and why). A query's list whose filter and order do not depend on the fields a mutation changes: `startQuery({ stableUnder: ['text'] })` or `defineQuery(fn, { stableUnder: ['text'] })`, patched in place instead (`tactiql agents mutations`; TACTIQL1373 for a value or a field the compiler cannot take). It selects only what this call reads and its `optimistic` writes: a page holding the todo by id that shows another field is asked again, unless the call reads that field from the result. `optimistic` has the
result's shape: the object `{ id, status }`; through a payload wrapper, the path `{ todo: { id, text } }`;
for a scalar result, typed objects `{ __typename: 'Todo', id, status }`, or `todos.map((t) => ({ __typename: 'Todo' as const, id: t.id }))`.
A value is object literals, conditions between them (`c ? { ... } : null`, `c && { ... }`) and, in an inserted value,
lists (`[]`, literals, `xs.map((x) => ({ ... }))`). Lists: `{ remove: todo }` (`remove: { from: feed, value }`: that feed only),
`{ insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer, comments: [] } } }`
(`into`: a list read from a query, a feed, or a definition's list as `startQuery`/`api.live` handed it out; no derived array, no call in its arguments; `value`: every field the list's
items read, `null`/`[]` for none yet, or TACTIQL1129 names the reader; with `refetch: false` the list is not asked: the row stays at `at` until it next is, unless the result has no object of its type or the value writes a field with arguments, TACTIQL1360). A subscription takes `insert: { into, at }` (each event's object, asking nothing; a row read with a prop is TACTIQL1361) and `remove: true | 'Comment' | { from: feed }`. Mistakes: `{ ...todo, status }`, a value in a variable
(TACTIQL1070); no `id` (TACTIQL1071); a list in `optimistic` (TACTIQL1074); `markAllRead({}, { optimistic })` for a field without
arguments (TACTIQL1032); a scalar result with none of `optimistic`, `remove`, `refetch` (nothing refreshes); a mirror in `useState`. The call resolves to the root field, rejects with urql's
`CombinedError`. `useAction(fn)` gives `[run, pending, error]`; `run` never rejects.

**5. A Refresh button.**

```tsx
// src/Inbox.tsx
import { isRefreshing, refetch, startQuery } from './graphql';
export function Inbox() {
  const query = startQuery();
  const todos = query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>);
  return <div><button disabled={isRefreshing(query)} onClick={() => refetch(query).catch(() => alert('Could not refresh.'))}>Refresh</button><ul>{todos}</ul></div>;
}
```

`refetch()` takes what `startQuery()` or `startPages()` returned (a child gets an `onRefresh` prop), keeps the
data on screen and resolves when fresh data is in, or rejects (the data stays); `isRefreshing(query)` is true until then (after a mutation that asks the query again too, not for a poll). A first load with any error,
partial data too, throws to the nearest `<QueryBoundary pending={…} fallback={(error, retry) => …}>` (generated
module); `startQuery({ partial: true })` shows partial data, with `errorsOf(query)`. `pollInterval: ms` refetches
while visible. With every root field under a false condition (`signedIn ? query.viewer : null`) nothing is sent.

**6. Page numbers**: the page is an argument; one page at a time (`startTransition` or `keepPrevious` keeps it on screen).

```tsx
// src/PagedTodos.tsx
import { startTransition, useState } from 'react';
import { startQuery } from './graphql';
export function PagedTodos() {
  const [page, setPage] = useState(0);
  const todos = startQuery().todos({ limit: 10, offset: page * 10 });
  const next = () => startTransition(() => setPage(page + 1));
  return <div><ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul><button onClick={next}>Next</button></div>;
}
```

```graphql
query PagedTodosQuery($offset: Int) { todos_dcffc55c: todos(limit: 10, offset: $offset) { id text } }
```

**7. A filtered list loaded page by page, whose rows run a mutation**: a hook owns the
`startPages()` feed and takes the filter; the parent hands each row a callback.

```tsx
// src/useInbox.ts
import { startPages, type Status } from './graphql';
export function useInbox(status: Status | null) {
  return startPages(
    // One more than shown: a next page exists only when the extra item came back.
    (query, offset = 0) => query.todos({ limit: 11, offset, status }),
    (page, offset) => (page.length > 10 ? offset + 10 : undefined),
  );
}

// src/InboxRow.tsx
import type { Todo } from './graphql';
export function InboxRow({ todo, onToggle }: { todo: Todo; onToggle: (todo: Todo) => void }) {
  return <li><input type="checkbox" checked={todo.status === 'DONE'} onChange={() => onToggle(todo)} />{todo.text}</li>;
}

// src/InboxPage.tsx
import { useDeferredValue, useState } from 'react';
import { startMutation, type Status, type Todo } from './graphql';
import { InboxRow } from './InboxRow';
import { useInbox } from './useInbox';
export function InboxPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const feed = useInbox(useDeferredValue(status)); // the old list stays until the new one is in
  const mutation = startMutation();
  const toggle = (todo: Todo) => {
    const next = todo.status === 'DONE' ? 'OPEN' : 'DONE';
    void mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: next } });
  };
  const rows = feed.pages.flatMap((page) => page.slice(0, 10)).map((todo) => <InboxRow key={todo.id} todo={todo} onToggle={toggle} />);
  const filter = <button onClick={() => setStatus(status ? null : 'OPEN')}>{status ? 'All' : 'Open only'}</button>;
  const more = (feed.hasMore || feed.error) && <button disabled={feed.loading} onClick={() => (feed.error ? feed.retry() : feed.loadMore())}>{feed.error ? 'Retry' : 'More'}</button>;
  return <div>{filter}<ul>{rows}</ul>{more}</div>;
}
```

```graphql
query useInboxPagesQuery($offset: Int, $status: Status) {
  todos_68520fe4: todos(limit: 11, offset: $offset, status: $status) { id ...InboxRow_todo }
}
fragment InboxRow_todo on Todo { id status text }
mutation InboxPage_toggle_toggleTodoMutation($id: ID!) { toggleTodo(id: $id) { id status } }
```

Both functions inline: the page from its query and the page parameter (its default is the first page's), then
the next parameter, or `null`/`undefined` for none. Ask for one more than shown (`page.length === 10` shows a
"More" that loads nothing at exactly 20). Cursors: `(query, after: string | null = null) => query.todoPages({
first: 10, after })`, then `(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)`. Not with
Graphcache's `relayPagination()`. A list of something takes it first, `startPages(author, (author, after:
string | null = null) => author.todoPages({ first: 10, after }), next)`: page one rides in `author`'s query (and
its preload); later pages read `author` by `node(id:)`, config `refetch` or the path your query took to it, else TACTIQL1165 shows the `refetchFrom` to write. `loadMore()`
sets `loading`, resolves when the page is in or failed (never rejects; calls share it). A failed page sets
`error` until `loadMore()` (retries) or `refetch(feed)`; `pages` and `hasMore` stay. `refetch(feed)` reloads
from the first page while `pages` stay, and rejects when a page fails. A mutation that returns a `Todo`
refetches each page (the list changes once all agree), unless `startPages(..., { stableUnder: ['status'] })` names every field it changes of items the feed holds (not one the paged field filters by): patched in place. A chat (opens at its end): `{ previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) }` with `last`/`before`; pages in list order, `hasPrevious`/`loadPrevious()` (no `loadMore()`); insert with `at: 'end'` (TACTIQL1296): no refetch.

**8. A value every query computes for itself**, read where it is used: no prop on the way down.

```tsx
// src/Avatar.tsx
import { createContext, useContext } from 'react';
import type { User } from './graphql';
export const AvatarSize = createContext(24);
export function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: useContext(AvatarSize) })} alt={user.name} />;
}
```

A query with `Avatar` in it computes `useContext(AvatarSize)` where it starts (`$size`, pattern 9); also a module const
or signal's `.value`, and operators over these (not mixed with props: `n + CFG.size` is TACTIQL1005). A prop is still the default.

**9. Schema data through context**: a provider, and readers anywhere below it.

```tsx
// src/SessionProvider.tsx
import { createContext, useContext, type ReactNode } from 'react';
import { Avatar } from './Avatar';
import { startQuery, type User } from './graphql';
export const Session = createContext<User | null>(null);
export function SessionProvider({ children }: { children: ReactNode }) {
  return <Session value={startQuery().viewer}>{children}</Session>;
}
export function Me() { // a reader: any module below the provider
  const viewer = useContext(Session);
  return viewer && <Avatar user={viewer} />;
}
```

```graphql
query SessionProviderQuery($size: Int!) { viewer { id ...Avatar_user } }
fragment Avatar_user on User { avatar_4bf36616: avatar(size: $size) id name }
```

What any `useContext(Session)`, `use()` or `<Session.Consumer>` (its function in place or named) reads goes
into every provider's query. The context: module-level, `null`/`[]` default; the value: query data, an object or
`useMemo()` holding it, a fragment prop (TACTIQL1139); readers' arguments: constants or values every query computes (TACTIQL1005).

## Queries outside components

**A todo preloaded on hover, rendered on click**: `defineQuery()` makes a query anything can
run, with one argument; what every reader reads (components, `api.fetch()`, hooks) is in it.

```tsx
// src/queries.ts
import { defineQuery } from './graphql';
export const todo = defineQuery((query, id: string) => query.todo({ id }));
// src/TodoLink.tsx
import { useClient } from 'urql';
import { connect } from './graphql';
import { todo } from './queries';
export function TodoLink({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const api = connect(useClient());
  return <button onMouseEnter={() => void api.preload(todo, id)} onClick={() => onOpen(id)}>Open</button>;
}
// src/TodoPage.tsx
import { startQuery } from './graphql';
import { todo } from './queries';
export function TodoPage({ id }: { id: string }) {
  const data = startQuery(todo, id);
  return data ? <h1>{data.text}</h1> : <p>Not found</p>;
}
```

```graphql
query queries_todoQuery($id: ID!) { todo_ddac779b: todo(id: $id) { id text } }
```

`connect(client)` also has `fetch(def, arg, { signal })` (rejects on any error, or abort), `watch(def, arg, listener)`, `query((query) =>
...)` (an operation per call), `mutation.field()`, `subscription.field()` (`for await`). A list: `const feed = definePages(page, next)`, read with
`startPages(feed, arg)` or `for await (const page of api.pages(feed, arg))`, not `startQuery()`/`fetch()` (TACTIQL1150). Mistakes: a second definition or a component's own `startQuery()`
repeating one; `defineQuery()` in a function (TACTIQL1090); state read in the callback, not passed as the argument (TACTIQL1092); `api.preload()` while rendering, or awaited in a loader; `JSON.stringify(data)` of the whole object (TACTIQL1351: name the fields); `const { fetch } = api` (TACTIQL1120).
**Signals** (`signals: true`): module-level `const todo = api.live(def, selected)`, read anywhere (`todo.data.value?.text`); not in a
function (TACTIQL1145), not `selected.value` (TACTIQL1146), not handed on (TACTIQL1148). A signal in a reader's argument reruns it (its own
data: TACTIQL1149); Vite hot updates dispose a module's previous live queries; tests: `mockLive(todo, fixture)`; sign-in: `connect(session)` of a signal of clients, not `session.value` (TACTIQL1245). **Server components** (`serverComponents: true`; `withTactiql()`): `await
getApi().fetch(def, arg)` (or its promise, read with `use()`), `getApi = cache(() => connect({ url }))` (TACTIQL1186), no hooks in what
the server runs (TACTIQL1185); live: `startQuery()` in `'use client'` under `<Hydrate api={api}>`; `api.accept(result)`.
**Signed-in apps**: the visitor's api per request, where the session is read: `cache(async () => connect({ url, fetchOptions: { headers:
{ authorization: token from (await cookies()) } }, clientComponentsAsVisitor: true }))`; the flag lets the HTML pass send client components'
queries as the visitor (else anonymously, with a development note; or `void api.preload(def, arg)`). Never on an api with the server's own
token, at module level, or without `cookies()`/`headers()`/a request (TACTIQL1270; `<Hydrate>` refuses it in a prerender or a second request).
Prerendered pages: a service api, no flag. Public data made once: `shared: true`. The GraphQL route checks the session (cookie or bearer),
persisted ids too; sign out: a server action deletes the cookie, then `window.location.assign()`.

## Costs to know

- A fragment spread on a list item is fetched for every item (a panel given `todos.find(...)`): pass the id
  instead (`<TodoDetails id={id} />`) and query it there, under a boundary of its own. `todo.comments().length` fetches every comment to count
  them: use a count field, or a limit. Every reader of a context adds its fields to every provider's query.

## Rules that produce errors

- Read schema data only from `startQuery()`, an executor result, a parameter of the function you are in, or a
  context (pattern 9); casts, `any`, `unknown` cast back and module variables cannot be traced (TACTIQL1001, TACTIQL1160, TACTIQL1215).
- Write field arguments as an object literal, or a value typed with only those arguments (TACTIQL1002, TACTIQL1003).
  Call mutation and subscription fields directly; do not store `mutation.addTodo` (TACTIQL1010). Pass a callback
  written inline or by name, and call it (or a list's, `cells[key](todo)`), not a copy kept for later (TACTIQL1055).
- A library call ties to the data it is handed what its types give in terms of the data's `T`: a string typed as a key of
  `T` is fetched (`sortBy(todos, 'text')`, `accessorKey: 'text'`; write it out or a union of literals, TACTIQL1013). A function
  handed apart from the data (a column helper's accessor), or data typed to read anything (`any[]`, TACTIQL1352): plain rows.

## Workflow

1. Edit, then run `tactiql check <changed files> --json` in the package that has `tactiql.config.*` (a monorepo's
   app, not its root). Exit code 0: done, once each `"severity": "note"` is read (TACTIQL1342: fetched whatever a guard says; follow `help` or keep it) and each string of `notes` (types without a key, with Graphcache: the config's `keys`, or `embedKeyless: true` where they are embedded on purpose; keys of enums or Booleans only: the config's `keys`; `tactiql agents mutations`).
   1: fix every `"severity": "error"`, run it again. 2: the command or config is wrong (`--config`, `--cwd`). Then `tactiql
   codegen` and `tactiql diff <changed files>` (what this edit costs; without files, the whole branch): state its cost lines (new request, `per item of`, a response) in your summary (`costs`).
2. When a diagnostic has `fix`, apply its `edits` as they are (`tactiql check --fix` applies every one). Else follow `help`: the recipe for its cause (`recipe.id`; `tactiql explain <code>` lists them).
3. `tactiql print <file>`: what a component fetches, which functions contribute, where merged reads landed (`# merges X
   ... into Y`), the `# typenames` that refetch it; why each field is there: `print <name> --json --fields` (exit 0 when that operation compiled, 2 when no operation's name contains it).
4. `tactiql why <file>:<line> --brief --json`: every read on a line, with its column, kind, operation and response path;
   an untraced read's `lost` is where the data was lost. Without `--brief`, in full; `<file>:<line>:<column>`: one read; `why Type.field --json`: every read of a field and the operations that fetch it, before changing the field. `tactiql at <position>` (as a diagnostic, tsc's `file(line,col)` or `grep -n` prints it): what an editor's hover says (the operations that fetch the read, with their limits), where the schema defines the field, how many reads it has (`--reads`); nothing read there: the nearest reads, exit code 1. `tactiql at <file>`: the requests and fragments the module makes.
5. A runtime error `tactiql: "x" was read from the data of ...` is a read the compiler did not see: find the cast or
   `any` around it and type the value with the generated types (if `tactiql print` selects it: a stale build, restart).
   `DataCloneError` in development only (`postMessage` to another window): pass `unguarded(data)` (`@tactiql/runtime`).
6. Tests: a screen on `<Provider value={mockClient({ ... })}>` (generated `graphql.testing.ts`; server code: `connect(mockClient(...))`),
   a component given data on `mock<Todo>({ ... })` (TACTIQL1110: fields with arguments need it); `tactiql print --fixture <Name>` prints
   either, a list, Map or record prop as what it is, a live query it reads as one `mockLive()` (each member of an object, what children read of it themselves too). Why each request was sent: `requestLog(client)`. Vitest: `@tactiql/vite-plugin`. More: `tactiql agents testing`.

## Commands

With `--json`, a command prints one JSON object on stdout (`version`, `ok`, `diagnostics`, `durationMs`, and its own fields) and nothing on stderr unless it failed (exit code 2).
`tactiql agents commands` lists each command's fields and what `why`'s kinds mean.

```
check [files...]           what the files fetch, their errors, the topics they use; --fix: apply every fix; --watch
print [files|names...]     each operation and fragment as sent, and what makes it; --fixture <Name>: a fixture of its reads
why <file>:<line>[:<col>]  each read: where it lands, the operations that fetch it and when; why Type.field: every read
diff [files] [--base <r>]  what the requests gain or lose against the snapshot or a base; --markdown, --fail-on <kinds>
at <file>:<line>[:<col>]   what an editor's hover says at a read, the schema's field, its reads; a file: its lenses
impact <next schema>       what a schema change breaks, read by read; exit 1 at --fail-on
explain [code]             a code's explanation, and a recipe for each cause
agents [topic]             this guide, or one topic (--topics, --all)
transform [files...]       the compiled modules (--out-dir <dir> | --stdout)
codegen | persist | init   the generated module; the persisted operations; what an app needs to start
```

A diagnostic: `{ code, severity, title, message, help, recipe?, topic?, file, range, related, fix? }`; ranges are 1-based, UTF-16 offsets.

## Rules by code (`tactiql explain <code>`: the explanation, and a recipe for each cause)

<!-- tactiql:recipes -->
