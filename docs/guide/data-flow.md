# What the compiler can follow

You can move schema data through ordinary TypeScript, and each read still finds its query. Where the
compiler can't follow, it reports an error with a fix. [Supported patterns](patterns.md) is the
short list to rely on. Come here when you ask "does it follow this?" or "is this always fetched?".

On this page:

- [When a condition saves a fetch](#when-a-condition-saves-a-fetch)
- What is followed: [values](#values), [functions and hooks](#functions-and-hooks),
  [components](#components), [lists you fill](#lists-and-maps-you-fill),
  [columns](#lists-of-columns-and-cells), [classes](#classes-and-methods),
  [state](#state-refs-and-stores), [packages](#code-the-compiler-cant-see)
- [Assumptions](#assumptions) about your code, and the check that catches a broken one

## When a condition saves a fetch

The query is sent before the component renders. A condition known at that point becomes `@include`:
its fields are fetched only while it holds, and the query is asked again when it changes. Any other
condition is left out, and its fields are always fetched. Your component renders the same either
way.

| Guard | Example | Fetched |
| --- | --- | --- |
| A prop | `{detailed && <Details todo={todo} />}` | Only while it holds |
| State declared **before** `startQuery()` | `const [open] = useState(false); const q = startQuery();` | Only while it holds |
| State declared **after** `startQuery()` | `const q = startQuery(); const [open] = useState(false);` | Always |
| A call | `{isAdmin() && <Admin todo={todo} />}` | Always. Write `const ok = isAdmin();` before `startQuery()` |
| Query data | `{todo.done && <Details todo={todo} />}`, `selected === todo.id` | Always, for every item |
| A child's own state, or its prop given query data | `open` in `Details`, `<Toggled detailed={todo.done} />` | Always |
| `switch` | `switch (kind) { case 'new': return <Details todo={todo} />; }` | Always. Use `if` or `?:` on a prop |
| `.filter` before `.map` | `todos.filter((t) => t.done).map((t) => <Details todo={t} />)` | For every item |
| A type check | `isUser(result) ? <Person value={result} /> : null` | For that type (`... on User`) |

When a left-out guard covers a component, a hook, a list or a field with arguments, `tactiql check`
notes it (TACTIQL1342). You have three choices:

1. Compute the condition before `startQuery()`.
2. Let the part ask for its object itself, with `const more = startQuery(todo)` in the component.
   That is a request of its own, sent only where the component is shown
   ([The same object again, by its key](definitions.md#the-same-object-again-by-its-key)). A type
   without `node(id:)` needs `refetch: { Board: 'board' }` in the config
   ([as for a board](nested-lists.md)).
3. Keep it, with `// tactiql-ignore TACTIQL1342` on the line before.

To find such guards, run `tactiql print`, which lists each with its field count, or
`tactiql why <file>:<line>` on the read or the guard.

**Calls that widen a guard.** A condition is also left out when something between `startQuery()` and
the read may change what it tests. That includes running a function the compiler can't see, such as
a callback from a prop: `items.forEach(props.onItem)`. The field is then always fetched, so it is
never missing.

**An argument that can throw**, such as `a / b` on bigints, is computed under the guards of its
read. When those can't be computed where the query starts, it is an error (TACTIQL1015).

## Values

| Code | What is fetched |
| --- | --- |
| `let todo = a; todo = b` | The reads of `todo`, on both `a` and `b` |
| `{ ...todo }`, `const { text, ...rest } = todo` | The fields that are read of the copy |
| A prop typed `{ name: string }` or `Pick<Todo, 'text'>` | The fields the type names |
| `node.__typename === 'User'`, a type predicate, an assertion function | Reads after it, as `... on User` |
| `todo[key]` with `key: 'text' \| 'done'` | Each field the key can name |
| `Object.entries`, `Object.values`, `structuredClone`, `Map`, `Set`, `Object.groupBy`, `Array.from` | What you read of the result |
| `todos.map((todo) => ({ todo }))`, `flatMap`, `reduce` into a list or an object | What you read of the items |

Limits:

- A key typed `keyof Todo` fetches every field it can name, lists and objects included (warning
  TACTIQL1343). Type it as the fields you read.
- A field with arguments can't be read through a `Pick`, a structural type or a key helper. Read it
  where the data is and pass the value on.
- Narrowing data to a type it can't be is an error (TACTIQL1085).
- A copy that mixes two objects, `{ ...first, author: second.author }`, can't be passed as one of
  them. Pass them separately.

## Functions and hooks

| Code | What is fetched |
| --- | --- |
| `authorOf(todo).name` | `author { name }`, on the data you passed in |
| `cell<T, K extends keyof T>(row: T, key: K)`, called as `cell(todo, 'done')` | `done` |
| A hook that owns a query ([pattern 1](patterns.md#patterns)) | What every caller reads, in the hook's query |
| A hook that returns a mutation's or subscription's result | What every caller reads, in that operation |
| `todos.map(renderRow)`, `pick(todos).text` | The same as a function written in place |
| `<Row onSelect={(todo) => track(todo.status)} />` | `status`, with the fields `Row` reads |

A component that calls a callback with schema data fetches what the callbacks of **all** its callers
read. The function can be written in place, named, wrapped in `useCallback`, picked with
`a ? f : g`, or passed on through up to 8 components.

A hook must be called where it is named. One that sits in a `let` or arrives as a prop can't be
followed: pass what it returns. Arguments in a caller's reads must be constants. Move others into
the hook.

## Components

| Code | Followed |
| --- | --- |
| `<Widget todo={todo} />` with `Widget` picked by a condition, from an object, or passed as a prop | Yes: what every component it may be reads |
| `memo`, `forwardRef`, a library wrapper typed with the component's props | Yes |
| Your own wrapper that only renders `<Inner {...props} />` | Yes. Any other wrapper is an error: render the component where the data is passed |
| `lazy(() => import('./Details'))`, `next/dynamic` | Yes, when the path is written out. The parent's query fetches the fields, also with `ssr: false`, and [the code loads with it](#code-that-loads-with-its-query) |
| [Context](components.md#data-through-context) made at the top of a module | Yes |
| [Live queries](signals.md) made with `api.live()` | Yes |

### Code that loads with its query

The browser asks for a lazy component's code together with the query that fetches its fields. It does
not wait for the answer:

```tsx
// src/TodoPage.tsx
import { lazy, Suspense } from 'react';
import { startQuery } from './graphql';

const Details = lazy(() => import('./Details'));

export function TodoPage({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>Not found</p>;
  return <Suspense fallback={<p>Loading…</p>}>{open && <Details todo={todo} />}</Suspense>;
}
```

```tsx
// src/Details.tsx
import type { Todo } from './graphql';

export default function Details({ todo }: { todo: Todo }) {
  return <p>{todo.text}</p>;
}
```

Here `Details` loads with the first query that has `open` set. `api.preload()` loads the code too.

This happens where the component is certain to render once the data is there. Otherwise its code loads
when it renders, so nobody downloads code they do not need:

- in a list, which may be empty
- behind a condition on data or state, such as `todo.done && <Details todo={todo} />` or a check of
  `__typename`. An exit for a missing object, as above, does not count.
- as a child of a component that may leave its children out, such as a dialog. Host elements,
  `Suspense`, `<Later>`, `QueryBoundary`, context providers and error boundaries always render theirs.
- when several components read the same definition or hook, since any of them may be the one on screen
- in a server component, or during server rendering
- when the component is made with `next/dynamic` or another library's wrapper in a different file than
  the query. Move the `dynamic()` call next to the query, or use React's `lazy()`, which works from any
  file.

## Lists and maps you fill

A list, `Map`, `Set` or object that the component makes and fills is followed: `list.push(todo)`,
`byId[todo.id] = todo`, `map.set(key, [...(map.get(key) ?? []), todo])`, or a `reduce` that starts
from `{}` or `[]`. So is one that a hook returns.

These are not, and give TACTIQL1001 or TACTIQL1007:

- a collection handed to a function in another module that may add to it;
- a list in a class field or at module level, which outlives the render;
- `push` into a list that something else may read, such as a readonly list you cast or immer's
  draft. Make a new list: `[...todos, todo]`.

## Lists of columns and cells

What every `cell` of a list of columns reads is fetched where you call the cells with a todo. The
columns may be in a module of their own:

```tsx
// src/columns.tsx
import type { ReactNode } from 'react';
import type { Todo } from './graphql';
export interface Column<Row> { title: string; cell: (row: Row) => ReactNode }
export const todoColumns: Column<Todo>[] = [
  { title: 'Todo', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author.name },
];

// src/TodoTable.tsx
import { todoColumns } from './columns';
import { startQuery } from './graphql';
export function TodoTable() {
  return (
    <table><tbody>
      {startQuery().todos({ limit: 20 }).map((todo) => (
        <tr key={todo.id}>{todoColumns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>
      ))}
    </tbody></table>
  );
}
```

```graphql
query TodoTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

A generic table component of yours works the same way:
`<Table rows={todos} columns={todoColumns} />`. The list must be a `const` that no module changes. A
`push` or an assignment to it anywhere in the project is an error that names the place
(TACTIQL1055). For table libraries, see [Tables](libraries.md#tables).

## Classes and methods

A method called with schema data fetches what that method reads. When the object may be one of
several classes, it fetches what the method reads in each of them: subclasses, implementations of an
interface, and classes of the same shape.

A class that stores data or callbacks in its constructor to use later is an error. Hand both to one
call: `render(rows, columns)`. Class components are not followed
([State and stores](state.md#where-the-data-goes)).

## State, refs and stores

State, a reducer or a ref is followed while only its own component sets it. A setter you hand on, or
a store, is not: the object may come from a query that has changed since. Keep the id and look the
object up in the current data ([pattern 3](patterns.md#patterns)).

## Code the compiler can't see

When you hand data to a package or a declared function, its types decide:

- A type that names fields (`{ name: string }`) fetches those fields.
- A schema type is an error (TACTIQL1007), because its reads would not be fetched.
- A place typed so loosely that anything can be read, such as `any`, is an error too (TACTIQL1352).
  See [Libraries that read fields by name](libraries.md#libraries-that-read-fields-by-name).

## Assumptions

The compiler moves arguments and conditions to where the query starts. Code that breaks these
assumptions compiles, but can fetch with an old value or miss a conditional field:

- **Arguments and conditions stay the same until the read.** Don't change props, state or module
  data between `startQuery()` and a read. A write the compiler can see is an error (TACTIQL1004).
- **Reading a property has no effects.** No getter that gives something else each time, and no
  proxy.
- **Code out of sight doesn't change what you give it.** A library function is assumed not to write
  to its arguments.
- **A function that returns its argument's type reads nothing of it.** `proxy<T>(value: T): T`
  fetches only what you read of the result. A field that the package lists inside is not fetched.
- **A context has the same value where the query starts.** A provider between the query and a read
  is an error when the compiler sees it (TACTIQL1137).
- **A lazy component is the module its loader names.** A loader or alias swapped at run time is not
  seen.

### The check in development and tests

The compiled read computes each argument again where you wrote it, and throws when it differs from
what the query was started with. This catches what the compiler can't see, so keep it on in your
tests.

| Where | How to have it |
| --- | --- |
| Vite dev server, and Vitest with `@tactiql/vite-plugin` | On by default |
| `next dev` | On by default |
| `@tactiql/unplugin`, or a build you test | `tactiql({ verify: true })` |
| `tactiql transform` | `--verify` |

It also needs `NODE_ENV` other than `production` and the runtime guard on. Values are compared as
they are sent, as JSON. A `File` or `Blob` compares by name, type, size and last change.

To set it by hand in Vitest:

```ts fragment
// vitest.config.ts
import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [tactiql({ verify: true })], test: { environment: 'happy-dom' } });
```

---

Next: [Persisted operations](persisted.md) · [All guides](README.md)
