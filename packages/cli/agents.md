# nogql: guide for coding agents

This project fetches GraphQL data with nogql: a compiler writes the queries from what the code reads.

## Mental model

1. `startQuery()` (from the generated module, usually `src/graphql.ts`) returns the
   schema's `Query` type. Every property you read on it, however far the value travels,
   becomes a field of the query of the function that called `startQuery()`.
2. Fields with arguments are methods: `user.avatar({ size: 24 })`; one non-null with only optional ones is also a property (`query.todos`).
3. A parameter typed with a schema type (`{ todo }: { todo: Todo }`, also `Todo | null`) is a
   fragment: passing data to it (a call or JSX) spreads its fields into the caller's query. What
   a callback prop reads (`onSelect={(t) => go(t.id)}`) is selected where the callee calls it.
4. A parameter typed structurally (`{ author }: { author: { name: string } }`) accepts schema
   data and plain objects. It selects exactly the fields its type names, where data is passed.
5. A function (a hook) may start a query and return its data. The hook owns the query: one
   operation, named after the hook. What each caller reads from the result is merged into
   the hook's query (`nogql print` and `nogql why` name the caller it came from).
6. `startMutation()` / `startSubscription()` return executors: each `mutation.addTodo({ ... })`
   call is an operation selecting what is read from its result (also when a hook returns it).
7. Arguments that are not literals become variables, computed where the query starts. Conditional
   reads (`show && todo.comments(...)`) become `@include`. Name a value to name its variable.
8. Data is read-only server data. Keep local state next to it: `{ ...todo, editing }`.
9. Never write GraphQL strings, `fetch` data, cast schema data to `any`, or edit the
   generated `src/graphql.ts` (`nogql codegen` after the schema changes).

## What a query argument may be

Allowed: literals, props and parameters (of a component or a hook), state (Preact signals'
`.value`, set in handlers or effects), module constants, and expressions over them:
`onlyOpen ? 'OPEN' : null`, `page * size`, `filter.status`. `null`/`undefined` if optional.

Not allowed: function calls (`Number(x)`: `const n = Number(x)` before `startQuery()`; a hook's
parameter may be any value, `useInbox(useDeferredValue(x))`), query data (`todo.id` from the same
query: start a second query in a child that takes the id), and bindings reassigned later. A
mutation's arguments must be known when it is sent. An argument is computed when the query starts:
do not change what it reads before the read (components must be pure anyway; change a copy). The
compiler rejects the writes it sees, at the write; in development and tests nogql checks every
argument at the read and throws if it changed. Keep that check on in tests (Vitest with the Vite
plugin has it, else `verify: true`). Inside a component that receives data (a fragment), field
arguments must be literals or the component's own props, with literal defaults.

Arguments and the conditions of a read (`if`, `?:`, `&&`, `||`, `??`) are computed again where the query starts: keep
them stable and free of effects (no changing getters, proxies, or argument that can throw unguarded).

When an argument changes, the query starts again: the component suspends and a `startPages()` list starts over;
the option `keepPrevious: true` keeps what is on screen until the new data is in (`isStale(query)`), like `useDeferredValue`.

## Patterns

Each pattern compiles as shown; documents are as `nogql print` prints them, without `__typename`.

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

**3. Keep a selection as an id in state** (state, refs, context, stores are not traced).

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

Lists refresh because every type an operation can return goes into urql's `additionalTypenames`:
after a mutation that returns a `Todo`, every query that can return a `Todo` refetches (one
returning a scalar: `{ context: { additionalTypenames: ['Todo'] } }`). Graphcache does not:
read the fields that change from the result so they are selected, and `refetch()` lists.
`optimistic` shows `status` at once; the server's answer replaces it, an error undoes it. Write
the id and the fields that change, in the call: not `{ ...todo, status }` nor options (a
variable, a spread) that may hold one (NOGQL1070), not without `id` (NOGQL1071), not to add or
remove items (NOGQL1074); no mirror in `useState`. The call resolves to the root field, rejects
with urql's `CombinedError`. `useAction(fn)` gives `[run, pending, error]`; `run` never rejects.

**5. A Refresh button.**

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';
export function Inbox() {
  const query = startQuery();
  const todos = query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>);
  return <div><button onClick={() => refetch(query)}>Refresh</button><ul>{todos}</ul></div>;
}
```

`refetch()` takes what `startQuery()` or `startPages()` returned (a child gets an `onRefresh`
prop), keeps the data on screen and resolves when fresh data is in, or rejects (the data
stays); the next render shows it. Lists already refresh after a mutation (pattern 4).
A first load with any error, partial data too, throws to the nearest `<QueryBoundary pending={…}
fallback={(error, retry) => …}>` (generated module; `retry` asks again). `startQuery({ partial: true })`
shows partial data, with `errorsOf(query)`. `pollInterval: ms` refetches while visible. With every
root field under a false condition (`signedIn ? query.viewer : null`) nothing is sent; no `pause`.

**6. Page numbers**: the page is an argument; one page at a time.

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

`startTransition` (or `keepPrevious`) keeps the page on screen while the next loads.

**7. Pages as components**: each page starts its own query; the parent keeps the cursors.

```tsx
// src/TodoPages.tsx
import { Suspense, useState } from 'react';
import { startQuery } from './graphql';
function TodoPage({ after, onMore }: { after: string | null; onMore?: (after: string) => void }) {
  const { edges, pageInfo } = startQuery().todoPages({ first: 10, after });
  const more = onMore && pageInfo.endCursor && <button onClick={() => onMore(pageInfo.endCursor!)}>More</button>;
  return <>{edges.map((edge) => <li key={edge.cursor}>{edge.node.text}</li>)}{more}</>;
}
export function TodoPages() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const pages = cursors.map((after, index) => (
    <Suspense key={after} fallback={<li>Loading…</li>}>
      <TodoPage after={after} onMore={index === cursors.length - 1 ? (next) => setCursors([...cursors, next]) : undefined} />
    </Suspense>
  ));
  return <ul>{pages}</ul>;
}
```

**8. A filtered list loaded page by page, whose rows run a mutation**: a hook owns the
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
  const more = feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>{feed.error ? 'Retry' : 'More'}</button>;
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

Both functions inline: the page from its query and the page parameter (its default is the
first page's), then the next parameter, or `null`/`undefined` for none. With `page.length === 10`
a list of exactly 20 shows a "More" that loads nothing: ask for one more, show 10. Cursors:
`(query, after: string | null = null) => query.todoPages({ first: 10, after })`, then `(page) =>
(page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)`. Not with Graphcache's `relayPagination()`.

| `Pages` | |
|---|---|
| first page | suspends; an error goes to the `QueryBoundary` (partial data too, unless `partial: true`) |
| `loadMore()` | sets `loading`; resolves when the page is in or failed, never rejects; calls while loading share it |
| a page fails | `error` is set, `pages` stay, `hasMore` stays `true`: call `loadMore()` again to retry |
| `error` clears | when `loadMore()` or `refetch(feed)` is called |
| `refetch(feed)` | reloads from the first page while `pages` stay; rejects when a page fails |
| a mutation returns a `Todo` | each page refetches; the list changes once all agree |
| an argument changes | the list starts over from its first page, which suspends (`keepPrevious`: the pages stay meanwhile) |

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

`connect(client)` also has `fetch(def, arg)` (rejects on any error), `watch(def, arg, (state) => ...)`,
`query((query) => ...)` (an operation per call), `mutation.field()` and `subscription.field()` (`for await`).
Mistakes: a second definition or a component's own `startQuery()` repeating one (two requests:
run the one definition); `defineQuery()` inside a function (NOGQL1090); reading state or a signal in
the callback instead of taking it as the argument (NOGQL1092); `api.preload()` while rendering (call
it from a handler, effect or loader); `JSON.stringify(data)` of fields nothing reads (NOGQL1096: map
to the fields you mean); `await api.preload()` in a route loader (blocks navigation: start it, return);
`const { fetch } = api` or `api.watch` passed as a value (NOGQL1120: call methods on the object).

## Costs to know

- A fragment spread on a list item is fetched for every item: a details panel given `todos.find(...)`
  adds its fields to every todo. Pass the id instead (`<TodoDetails id={id} />`) and query it there.
- `todo.comments().length` fetches every comment to count them: use a count field, or a limit.

## Rules that produce errors

- Read schema data only from `startQuery()`, an executor result, or a parameter of the
  function you are in; casts, `any` and module variables cannot be traced (NOGQL1001).
- Write field arguments as an object literal, at the call (NOGQL1002, NOGQL1003).
- Pass a callback written inline or by name, and call it, not a copy kept for later (NOGQL1055).
- Call mutation and subscription fields directly; do not store `mutation.addTodo` (NOGQL1010).

## Workflow

1. Edit, then run `nogql check <changed files> --json` in the package that has `nogql.config.*` (a monorepo's
   app, not its root: `pnpm exec nogql` is not found there). Exit code 0: done. 1: fix every diagnostic with
   `"severity": "error"` and run it again. 2: the command or config is wrong (`--config <file>`, `--cwd <dir>`).
2. When a diagnostic has `fix`, apply its `edits` as they are. Else follow `help` (`nogql explain <code>`).
3. `nogql print <file>`: what a component fetches, which functions contribute, where
   merged reads landed (`# merges X ... into Y`), and the `# typenames` that refetch it.
4. `nogql why <file>:<line> --brief --json`: every read on a line, with its column, kind, operation and response path;
   an untraced read's `lost` is where the data was lost. Without `--brief`, in full; `<file>:<line>:<column>`: one read.
5. A runtime error `nogql: "x" was read from the data of ...` is a read the compiler did not see: find the cast or
   `any` around it and type the value with the generated types (if `nogql print` selects it: a stale build, restart).
   `DataCloneError` in development only (`postMessage` to another window): pass `unguarded(data)` (`@nogql/runtime`).
6. Tests render a component that receives data with `mock<Todo>({ ... })` from `@nogql/runtime/testing` (`nogql print --fixture <Component>`
   prints one; a plain object reading fields with arguments: NOGQL1110). Vitest: `@nogql/vite-plugin` in its plugins.

## Commands

With `--json`, a command prints one JSON object on stdout (`version`, `ok`, `diagnostics`,
`durationMs`, and what is listed below) and nothing on stderr unless it failed (exit code 2).

```
check [files...]           operations: [{ name, kind, id, file }], feeds (with files: other modules' operations their reads are in)
print [files|names...]     --fixture <Component>: fixtures: [{ component, fragment, file, on, code }]; else
                           operations: [{ name, kind, id, file, document, variables: [{ name, type, expression }],
                             rootFields: [{ responseKey, field }], typenames,
                             fragments: [{ name, file, function, readsFrom?, definition?, merged?, into? }] }],
                           fragments: [{ name, on, file, document (as written), sent: [{ document, operations }], into? }]
why <file>:<line>[:<col>]  kind, read: { field, text, range }, landings: [{ root, on, field, key, path, structural? }],
                           operations: [{ operation, via, path }], untraced?, selectedAt: [...], nearest?, arguments?
                           (without <col>: file, line, reads: [{ line, column, kind, ... }], calls? on a line without reads)
                           --brief: reads: [{ line, column, text, kind, operation, path, lost?, variable? }]
explain [code]             codes: [{ code, title, explanation, recipes }]
transform [files...]       --out-dir <dir> | --stdout; files: [{ file, dependencies, dependents }] (bundlers: @nogql/unplugin)
codegen | persist | init
```

`why` kinds: `read` (selected), `untraced` (an error; `untraced` is the lost hop), `structural`
(a plain object type; `selectedAt`: the call sites that select it), `none` (`nearest` read),
`argument` (`arguments`: the variable of each operation it becomes and its expression, or the literal).

A diagnostic: `{ code, severity, title, message, help, file, range, related, fix? }`. A range is
`{ start, end }` of `{ line, column, offset }`: 1-based lines and columns, UTF-16 offsets.

## Fixes by code

Run `nogql explain <code>` for the explanation and every recipe.

<!-- nogql:recipes -->
