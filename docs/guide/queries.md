# Reading data

Start a query in the component that decides what to load, then read fields as plain properties. This
page covers what gets fetched and what you can pass as an argument.

On this page:

- [Queries](#queries): a list, a row, and the query they produce
- [The rules](#the-rules) the compiler follows
- [What a query argument may be](#what-a-query-argument-may-be)
- [Skip a query](#skip-a-query)
- [Costs to know](#costs-to-know)

For loading states, errors, refreshing and polling, see [Loading, refreshing and
errors](loading.md).

## Queries

Say you want the list from [Setup](setup.md#render-your-first-query) to show comments on demand.
Call `startQuery()` at the top level of the component, like any hook, and put a condition around the
read of `comments`. Then give the component both props in `main.tsx`:
`<TodoList limit={5} showComments={false} />`.

The component suspends while its first result loads. The `QueryRoot` from Setup shows the loading
message meanwhile.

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

Run `npx --no -- tactiql print src/TodoList.tsx` in the app directory. The list and the row share one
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

## The rules

`tactiql codegen` turns your schema into a TypeScript module. `init`, the Vite plugin and the CLI
run it for you. Object types become type aliases, unions and interfaces become unions of their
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
   all arguments are optional and the field can't be null, you can leave out the call: `query.todos`.
   Always call a field that may be null, such as `issue.labels()` in GitHub's schema.
5. **A condition around a read becomes `@include`** when it can be decided as the query starts.
   Otherwise the field is always fetched. This holds for `if`, `&&`, `||` and `?:`.
6. **Checking `__typename` narrows a union.** Reads after `node.__typename === 'User'` go into
   `... on User`. `'text' in node` narrows too.
   A field its types return with different types (`status` of a run and of a backfill) keeps its
   name in your code; the request asks for each under a key of its own.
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
when they differ. This check runs in the Vite dev server, in `next dev`, in Vitest, and where you
set `verify: true` ([Assumptions](data-flow.md#assumptions)).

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

This block, like most in the guide, leaves out `__typename`, which TactiQL also selects.

A literal is written into the query. Anything else becomes a variable. To see which variable an
argument became, run `tactiql why <file>:<line>:<column>` on it.

When an argument changes, the component suspends again while the new data loads. To keep the old
data on screen meanwhile, see [Keeping data on screen](loading.md#keeping-data-on-screen).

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

All of a field's arguments may be one constant object, `user.avatar(SMALL)`, or one of two objects a prop
picks: `user.avatar(big ? { size: 96 } : { size: 32 })`.

### Arguments in a loop

A query asks for a field once for each argument it knows when it starts, so the item of a loop cannot be
an argument. Write one call for each value: `user.avatar({ size: 24 })` and `user.avatar({ size: 48 })`.

## Skip a query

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

## Costs to know

- Giving one item of a list to a component fetches that component's fields for every item, also when
  you pick it with `todos.find(...)`: the object comes out of the list, so each item may be the one.
  When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a
  query there.
  `tactiql diff` points it out when [a change adds such a cost](costs.md#what-a-change-costs).
- `todo.comments().length` fetches the id of every comment to count them. Use a count field when the
  schema has one, or set a limit: `todo.comments({ first: 10 })`.
- A condition the query cannot compute when it starts is left out, so its fields are fetched for
  every item. `tactiql check` notes it (TACTIQL1342). See [When a condition
  saves a fetch](data-flow.md#when-a-condition-saves-a-fetch).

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

---

Next: [Loading, refreshing and errors](loading.md) · [All guides](README.md)
