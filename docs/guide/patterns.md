# Supported patterns

Code you can copy, the patterns you can rely on, and what to write in place of code the compiler
refuses.

On this page:

- [What you can rely on](#what-you-can-rely-on)
- [What is refused, and what to write instead](#what-is-refused-and-what-to-write-instead)
- [Patterns](#patterns): nine recipes, from a hook that owns a query to a paged list

This list is fixed for the 0.1 releases:

- **Code on this page** keeps compiling. If it stops, or fetches too much, please report a bug.
- **Other code** may compile today and be refused by a later version. The error says what to write
  instead.
- **A field missing at run time without a word from the compiler** is always a bug. Report it with
  the output of `tactiql check`.

## What you can rely on

| Pattern | Rule | More |
| --- | --- | --- |
| Start a query | `startQuery()` at the top of a component or a `use...` hook | [Queries](queries.md#queries) |
| Pass data down | A prop or parameter with a type from `./graphql`, or a type that names the fields (`{ name: string }`) | [The rules](queries.md#the-rules) |
| Name it | `const`, destructuring, `?.`, `??`, `{ ...todo, editing: true }` | [Data flows](data-flow.md) |
| Go through a list | `map`, `filter`, `find`, `sort` on a copy, `for…of`, a list or `Map` the component fills itself | [Data flows](data-flow.md) |
| Read on a condition | `if`, `&&`, `?:`, an early `return`. Known before `startQuery()`: the field is left out when it is false. Otherwise: always fetched | [Guards](data-flow.md#when-a-condition-saves-a-fetch) |
| Tell types apart | `node.__typename === 'User'` | [The rules](queries.md#the-rules) |
| Pass arguments | Literals, props, and state or constants from before `startQuery()`, converted in place with `Number(x)` or `text.trim()` | [Arguments](queries.md#what-a-query-argument-may-be) |
| Hand a child a callback | The callback reads the field and returns the value the child shows | [Callbacks](components.md#passing-data-through-a-callback) |
| Remember a selection | Keep its id in state and look it up in the query's list, or keep the object in a `useState`, `useReducer` or `useRef` that only its own component sets | [State](libraries.md#state-stores-and-class-components) |
| Share through context | A context made at the top of a module with a `null` default | [Context](components.md#data-through-context) |
| Query outside a component | `defineQuery()` at the top of a module, run by its name | [Definitions](definitions.md#queries-outside-components) |
| Load more | `startPages()` with two functions written in the call | [Lists and pagination](pagination.md) |
| Change data | `startMutation()` or `useAction()`, with options written in the call | [Mutations](mutations.md) |

One screen that uses seven of them:

```tsx
// src/TodoScreen.tsx
import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

function Details({ todo, note }: { todo: Todo; note: (todo: Todo) => string }) {
  return <aside>{todo.text}, by {todo.author.name}, {note(todo)}</aside>;
}

export function TodoScreen({ limit, showComments }: { limit: string; showComments: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const todos = startQuery().todos({ limit: Number(limit) });
  const open = todos.find((todo) => todo.id === openId);
  return (
    <main>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => setOpenId(todo.id)}>
          {todo.text}
          {showComments && todo.comments({ first: 2 }).map((comment) => <q key={comment.id}>{comment.body}</q>)}
        </button>
      ))}
      {open && <Details todo={open} note={(todo) => (todo.status === 'OPEN' ? 'to do' : 'done')} />}
    </main>
  );
}
```

## What is refused, and what to write instead

| Instead of | Write | Code |
| --- | --- | --- |
| A todo in a store, or in state whose setter a child gets | Its id; look the todo up in the query's list | TACTIQL1001 |
| `any`, as a type or a cast | The type from `./graphql`, or one that names the fields | TACTIQL1160 |
| `todo[key]` with `key: string`, or `todo as Record<string, unknown>` | `key: 'text' \| 'done'`, or a type that names the fields | TACTIQL1013 |
| An argument read from the query's own data | A child component that takes the value and starts its own query | TACTIQL1004 |
| A whole todo for code the compiler cannot see (analytics, a package's `.d.ts`) | The values it needs: `track({ id: todo.id })` | TACTIQL1352 |
| `JSON.stringify(todo)` | The fields you mean: `JSON.stringify({ text: todo.text })` | TACTIQL1351 |

`tactiql explain TACTIQL1001` prints the change to make, for any code. [Errors and how to fix
them](errors.md#what-is-an-error-and-how-to-fix-it) lists them all. Two of them in code:

```tsx error TACTIQL1160
// src/Loose.tsx
import { startQuery } from './graphql';

export function Loose() {
  const todo: any = startQuery().todos({ limit: 1 })[0]; // TACTIQL1160: nothing says what is read
  return <p>{todo?.text}</p>;
}
```

```tsx error TACTIQL1013
// src/Column.tsx
import { startQuery } from './graphql';

export function Column({ field }: { field: string }) {
  const todos = startQuery().todos({ limit: 20 });
  return todos.map((todo) => <td key={todo.id}>{String((todo as Record<string, unknown>)[field])}</td>); // TACTIQL1013
}
```

## Patterns

These use the schema of [`examples/todos`](../../examples/todos/schema.graphql). The queries are
what `tactiql print` prints, without the `__typename` that every selection gets.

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

**2. A presentational component typed by its fields.** It takes any object with a name.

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

**3. A selection kept as an id in state.** Looking it up in the current data means it shows the
current object after a refetch.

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

You can also keep the object itself in state that only this component sets, but it then stays as it
was when clicked ([State](libraries.md#state-stores-and-class-components)). The team in
[examples/pokedex](../../examples/pokedex/README.md#read-these-first) is a larger example.

**4. A mutation that shows its result at once.**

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

`optimistic` shows the new status before the server answers. After the answer, queries that show the
todo are updated or asked again, and lists of todos are asked again. See [Optimistic
updates](mutations.md#optimistic-updates) and [What a mutation asks
again](cache.md#what-a-mutation-asks-again).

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

The data stays on screen while the request runs, and also when it fails: `refetch` then rejects. A child that needs to refresh takes an `onRefresh`
prop. See [Refetching](loading.md#refetching).

**6. Page numbers.** The page is a query argument, and one page shows at a time.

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

`startTransition` keeps the current page on screen while the next loads. In Preact, use
[`keepPrevious`](loading.md#keeping-data-on-screen).

**7. A filtered list loaded page by page, whose rows run a mutation.** A hook owns the feed and
takes the filter. The page hands each row a callback.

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

The query asks for one item more than it shows. The extra item says whether there is a next page, so
a list of exactly 20 does not offer a "More" that loads nothing. For cursors, and for what each part
of `feed` does, see [Pagination](pagination.md#pagination).

**8. A value every query computes for itself**, with no prop on the way down.

```tsx
// src/Avatar.tsx
import { createContext, useContext } from 'react';
import type { User } from './graphql';
export const AvatarSize = createContext(24);
export function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: useContext(AvatarSize) })} alt={user.name} />;
}
```

A query that includes `Avatar` computes `useContext(AvatarSize)` where it starts. Use this for
values that apply to the whole app, and a prop for the rest. See [Values every query can
compute](components.md#values-every-query-can-compute).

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
fragment Avatar_user on User { avatar_659d836a: avatar(size: $size) id name }
```

What any reader of `Session` reads goes into the query of every provider. See [Data through
context](components.md#data-through-context).

---

Next: [State, tables and libraries](libraries.md) · [All guides](README.md)
