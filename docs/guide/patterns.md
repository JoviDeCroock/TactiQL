# Supported patterns

What you can write and rely on, on one page. The compiler accepts more than this: when code
that is not on this page compiles, its query is right, but a later version may refuse the
code with an error.

This list is fixed for the 0.1 releases. Three things follow from that:

- **On this page:** it keeps compiling. When it stops, or fetches too much, report it as a bug.
- **Not on this page:** the compiler may refuse it. The error names the place and what to write
  instead. Move to a pattern below; the error is not a gap waiting to be filled.
- **A field missing at run time without a word from the compiler** is always a bug, whatever
  the code looks like. Report it with the output of `tactiql check`.

## What you can rely on

| Pattern | Rule | More |
| --- | --- | --- |
| Start a query | `startQuery()` at the top of a component or a `use...` hook | [Queries](queries.md#queries) |
| Pass data down | A prop or parameter with a type from `./graphql`, or a type that names the fields (`{ name: string }`) | [The rules](queries.md#the-rules) |
| Name it | `const`, destructuring, `?.`, `??`, `{ ...todo, editing: true }` | [Data flows](costs.md#data-flows-the-compiler-follows) |
| Go through a list | `map`, `filter`, `find`, `sort` on a copy, `for…of`, a list or `Map` the component fills itself | [Data flows](costs.md#data-flows-the-compiler-follows) |
| Read on a condition | `if`, `&&`, `?:`, an early `return`. Known before `startQuery()`: the field is left out when it is false. Otherwise: always fetched | [Guards](costs.md#guards-the-query-keeps-and-those-it-cannot) |
| Tell types apart | `node.__typename === 'User'` | [The rules](queries.md#the-rules) |
| Pass arguments | Literals, props, and state or constants from before `startQuery()`, converted in place with `Number(x)` or `text.trim()` | [Arguments](queries.md#what-a-query-argument-may-be) |
| Hand a child a callback | The callback reads the field and returns the value the child shows | [Callbacks](queries.md#passing-data-through-a-callback) |
| Remember a selection | Keep its id in state and look it up in the query's list, or keep the object in a `useState`, `useReducer` or `useRef` that only its own component sets | [State](queries.md#state-stores-and-class-components) |
| Share through context | A context made at the top of a module with a `null` default | [Context](queries.md#data-through-context) |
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

Every code is in [Errors and how to fix them](errors.md#what-is-an-error-and-how-to-fix-it), and
`tactiql explain TACTIQL1001` prints the change to make. Two of them, as the compiler sees them:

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

Next: [Mutations, subscriptions and the cache](mutations.md) · [All guides](README.md)
