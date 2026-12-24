# State and stores

Keep a selection in state, share data through a store such as zustand, or use Preact signals.

On this page:

- [Where the data goes](#where-the-data-goes): the short answer
- [Keep the id](#keep-the-id), the default choice
- [Keep the object in local state](#keep-the-object-in-local-state): `useState`, `useRef`, `useReducer`
- [Stores](#stores) and [class components](#class-components)
- [Preact signals](#preact-signals)

## Where the data goes

| Where the data goes | What to do |
| --- | --- |
| `useState`, `useReducer` or `useRef` that only this component sets | Schema objects are fine, also inside an object: `{ step: 2, todo }` |
| State whose setter a child gets | Keep the id, and look the object up in the query's data |
| A store such as zustand | Put in ids or plain objects |
| A class component | Rewrite it as a function |

## Keep the id

This is the default choice. The lookup finds the current object, also after a refetch. [Pattern
3](patterns.md#patterns) shows it for a selection. Here it is for a list the user reorders:

```tsx
// src/Reorder.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function Reorder() {
  const todos = startQuery().todos({ limit: 20 });
  const [order, setOrder] = useState(() => todos.map((todo) => todo.id));
  const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));
  return (
    <ul>
      {rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>Reverse</button>
    </ul>
  );
}
```

A todo that the query brings later is not in `order` until you add its id. One the query no longer
returns drops out of the rows.

## Keep the object in local state

State that only its own component sets may hold a schema object. Reads through the state are fetched
like reads of the list.

```tsx
// src/Selected.tsx
import { useState } from 'react';
import { startQuery, type Todo } from './graphql';
export function Selected() {
  const todos = startQuery().todos({ limit: 20 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => setSelected((previous) => (previous?.id === todo.id ? null : todo))}>{todo.text}</button>
      ))}
      {selected && <p>{selected.status}</p>}
    </div>
  );
}
```

The state keeps the object it was given. After a refetch it shows the old values until it is set
again, and the console says so once in development. Keep the id if that matters.

A ref and a reducer work the same way:

```tsx
// src/Picked.tsx
import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';
export function Picked() {
  const todos = startQuery().todos({ limit: 20 });
  const picked = useRef<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => { picked.current = todo; }}>{todo.text}</button>
      ))}
      <button onClick={() => alert(picked.current?.status)}>Show</button>
    </div>
  );
}
```

```tsx
// src/Chosen.tsx
import { useReducer } from 'react';
import { startQuery, type Todo } from './graphql';
type Choice = { chosen: Todo | null };
type Choose = { type: 'choose'; todo: Todo } | { type: 'clear' };
function choose(state: Choice, action: Choose): Choice {
  return action.type === 'choose' ? { chosen: action.todo } : { ...state, chosen: null };
}
export function Chosen() {
  const todos = startQuery().todos({ limit: 20 });
  const [state, dispatch] = useReducer(choose, { chosen: null });
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => dispatch({ type: 'choose', todo })}>{todo.text}</button>
      ))}
      {state.chosen && <p>{state.chosen.status}</p>}
    </div>
  );
}
```

The compiler follows these under three conditions (TACTIQL1001 otherwise):

- **The setter, `dispatch` or ref stays in the component.** To let a child choose, hand it a
  function that calls `dispatch`.
- **The value is replaced, never changed in place.** Write `ref.current = [...ref.current, todo]`
  rather than `ref.current.push(todo)`. The same goes for a list in state or in a reducer.
- **The reducer is a function of the same module**, not exported and used by one `useReducer`.

## Stores

To share a selection, keep its id in the store. [The TACTIQL1001
sample](errors.md#what-is-an-error-and-how-to-fix-it) shows the code before and after. To share whole
rows, read on.

The compiler sees the query and it sees the component that reads the store, but not that the store
connects them. With zustand (`npm install zustand`), put in plain objects with the fields the readers need, made where the query's data
is:

```tsx
// src/rows.ts
import { create } from 'zustand';
export interface Row { id: string; text: string }
export const useRows = create<{ rows: Row[]; setRows: (rows: Row[]) => void }>()((set) => ({
  rows: [],
  setRows: (rows) => set({ rows }),
}));

// src/RowLoader.tsx
import { useEffect } from 'react';
import { startQuery } from './graphql';
import { useRows } from './rows';
export function RowLoader() {
  const todos = startQuery().todos({ limit: 20 });
  const setRows = useRows((state) => state.setRows);
  useEffect(() => setRows(todos.map((todo) => ({ id: todo.id, text: todo.text }))), [todos, setRows]);
  return null;
}

// src/RowList.tsx
import { useRows } from './rows';
export function RowList() {
  const rows = useRows((state) => state.rows);
  return <ul>{rows.map((row) => <li key={row.id}>{row.text}</li>)}</ul>;
}
```

## Class components

Reading `this.props` of schema data is reported once per class (TACTIQL1001). Write the component as
a function: state goes to `useState`, and `componentDidMount` to `useEffect`. A class that gets no
schema data, such as an error boundary, is fine.

## Preact signals

Signals from `@preact/signals`, or `@preact/signals-react` in a React app, work in arguments and
conditions like other state. Set `.value` in an event handler or an effect, and the query starts again
with the new value.

```tsx
// src/TodoSearch.tsx
import { useSignal } from '@preact/signals';
import { startQuery } from './graphql';

export function TodoSearch() {
  const limit = useSignal(10);
  const details = useSignal(false);
  const todos = startQuery().todos({ limit: limit.value });           // $limit
  return (
    <div>
      <button onClick={() => (limit.value += 10)}>More</button>
      <button onClick={() => (details.value = !details.value)}>Details</button>
      {todos.map((todo) => <p key={todo.id}>{todo.text} {details.value && todo.status}</p>)}  {/* @include(if: $details) */}
    </div>
  );
}
```

```graphql
query TodoSearchQuery($limit: Int, $details: Boolean!) {
  todos_10fafee0: todos(limit: $limit) {
    id
    status @include(if: $details)
    text
  }
}
```

Setting a signal while rendering, before the read, is an error (TACTIQL1004). To hold a query's
result in signals, see [Queries as signals](signals.md).

---

Next: [Tables, charts and lodash](libraries.md) · [All guides](README.md)
