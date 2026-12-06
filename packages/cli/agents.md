# nogql: guide for coding agents

This project fetches GraphQL data with nogql. There are no `.graphql` documents to
write: a compiler reads the TypeScript and writes the queries from what the code reads.

## Mental model

1. `startQuery()` (from the generated module, usually `src/graphql.ts`) returns the
   schema's `Query` type. Every property you read on it, however far the value travels,
   becomes a field of the query of the function that called `startQuery()`.
2. Fields with arguments are methods: `query.todos({ limit: 10 })`, `user.avatar({ size: 24 })`.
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
7. Arguments that are not literals become variables, computed where the query starts.
   Conditional reads (`show && todo.comments(...)`) become `@include`.
8. Data is read-only server data. Keep local state next to it: `{ ...todo, editing }`.
9. Never write GraphQL strings, `fetch` data, cast schema data to `any`, or edit the
   generated `src/graphql.ts` (run `nogql codegen` after the schema changes).

## What a query argument may be

Allowed: literals, props and parameters (of a component or a hook), state, module
constants, and expressions over them: `onlyOpen ? 'OPEN' : null`, `page * size`,
`filter.status`. `null` or `undefined` for an optional argument is fine.

Not allowed: function calls (`Number(x)`: convert where the value is made), query data
(`todo.id` from the same query: start a second query in a child that takes the id), and
bindings reassigned later. A mutation's arguments must be known when it is sent.
Inside a component that receives data (a fragment), field arguments must be literals or
the component's own props, with literal defaults.

Arguments and the conditions of a read (`if`, `?:`, `&&`, `||`, `??`) are computed again
where the query starts: keep them stable and free of effects until the read (no changing
getters, no proxies). Library calls are assumed not to change their arguments. An argument
that can throw (`a / b` on bigints, `key in obj`) must be guarded by values known at the start.
In development, a read throws when such a value differs from what the query was started with.

## Patterns

Each pattern compiles as shown. Documents are what `nogql print` prints, on fewer lines and
without the `__typename` nogql adds to every selection.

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

**3. Keep a selection as an id in state** (state, refs, context and stores are not traced),
and look it up in the current data.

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
after a mutation that returns a `Todo`, every query that can return a `Todo` refetches. With
Graphcache, read the fields that change from the result (`const { status } = await
mutation.toggleTodo({ id })`) so they are selected. `optimistic` shows `status` at once wherever
the todo is; the server's answer replaces it, an error undoes it. Write the id and the fields
that change: not `{ ...todo, status }` (NOGQL1070), not without `id` (NOGQL1071), not to add
or remove items (lists refresh when the mutation returns, NOGQL1074); do not mirror it in `useState`.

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

```graphql
query InboxQuery { todos_c05b16f7: todos(limit: 5) { id text } }
```

`refetch()` takes what `startQuery()` or `startPages()` returned (a child gets an `onRefresh`
prop), keeps the data on screen and resolves when fresh data is in; it renders next, not in
the closure that awaited. Lists already refresh after a mutation (pattern 4).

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

`startTransition` keeps the page on screen while the next loads (Preact shows the fallback).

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

```graphql
query TodoPages_TodoPageQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { cursor node { id text } } pageInfo { endCursor } }
}
```

**8. One list loaded page by page**: `startPages()`.

```tsx
// src/Feed.tsx
import { refetch, startPages } from './graphql';
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  const items = feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.cursor}>{edge.node.text}</li>);
  const more = feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>;
  return <div><ul>{items}</ul>{more}<button onClick={() => refetch(feed)}>Refresh</button></div>;
}
```

```graphql
query Feed_feedPagesQuery($after: String) {
  todoPages_2e050dfb: todoPages(after: $after, first: 10) { edges { cursor node { id text } } pageInfo { endCursor hasNextPage } }
}
```

Both functions inline: the page from its query and the page parameter (its default is the
first page's), then the next parameter or `undefined`. Offsets: `(query, offset = 0) => ...`,
`(page, offset) => (page.length === 10 ? offset + 10 : undefined)`. The first page suspends;
`loadMore()` sets `loading`, then `error`, keeping `pages`. Pages stay current; a mutation
returning a `Todo` refetches each, and the list changes only once all agree.

## Costs to know

- A fragment spread on a list item is fetched for every item: a details panel given
  `todos.find(...)` adds its fields to every todo of the list. When the schema fetches one
  item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
- `todo.comments().length` fetches every comment (its id) to count them. Use a count
  field when the schema has one, or a limit: `todo.comments({ first: 10 })`.

## Rules that produce errors

- Read schema data only from `startQuery()`, an executor result, or a parameter of the
  function you are in; casts, `any` and module variables cannot be traced (NOGQL1001).
- Write field arguments as an object literal, at the call (NOGQL1002, NOGQL1003).
- Pass a callback written inline or by name, and call it, not a copy kept for later (NOGQL1055).
- Call mutation and subscription fields directly; do not store `mutation.addTodo` (NOGQL1010).

## Workflow

1. Edit, then run `nogql check <changed files> --json`. Exit code 0: done. 1: fix every
   diagnostic with `"severity": "error"` and run it again. 2: the command or config is wrong.
2. When a diagnostic has `fix`, apply its `edits` as they are. Otherwise follow `help`, or
   run `nogql explain <code>` for every recipe.
3. `nogql print <file> --json`: what a component fetches, and which functions contribute.
4. `nogql why <file>:<line> --json`: every read on a line, with its column, and where it
   goes. `nogql why <file>:<line>:<column>` explains one read.
5. A runtime error `nogql: "x" was read from the data of ...` is a read the compiler did not
   see: find the cast or `any` around it and type the value with the generated types.
   `DataCloneError` in development only (`postMessage` to another window): pass `unguarded(data)` (`@nogql/runtime`).

## Commands

With `--json`, a command prints one JSON object on stdout (`version`, `ok`, `diagnostics`,
`durationMs`, and what is listed below) and nothing on stderr unless it failed (exit code 2).

```
check [files...]           operations: [{ name, kind, id, file }]
print [files|names...]     operations: [{ name, kind, id, file, document, variables: [{ name, type, expression }],
                             fragments: [{ name, file, function, readsFrom? }] }], fragments: [{ name, on, file, document, mergedInto? }]
why <file>:<line>[:<col>]  kind, read: { field, text, range }, landings: [{ root, on, field, key, path, structural? }],
                           operations: [{ operation, via, path }], untraced?, selectedAt: [...], nearest?
                           (without <col>: file, line, reads: [{ line, column, kind, ... }])
explain [code]             codes: [{ code, title, explanation, recipes }]
codegen | persist | init
```

`why` kinds: `read` (selected), `untraced` (an error; `untraced` is the lost hop), `structural`
(a plain object type; `selectedAt` lists the call sites that select it), `none` (nothing
there; `nearest` is the closest read on the line).

A diagnostic: `{ code, severity, title, message, help, file, range, related, fix? }`. A range is
`{ start, end }` of `{ line, column, offset }`: 1-based lines and columns, UTF-16 offsets.

## Fixes by code

Run `nogql explain <code>` for the explanation and every recipe.

<!-- nogql:recipes -->
