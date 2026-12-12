# tactiql agents again: the same object again, by its key

`startQuery(todo)` in a component given an object reads that object again in a request of its own,
sent when the component mounts: the parent's query selects only its key, what is read from the
result is asked by that key. It is the way to fetch a part only where it is shown, and what
TACTIQL1342 (a guard the query cannot keep) and TACTIQL1349 (a request per row) point to.

## Read it again where it is shown

```tsx
// src/Details.tsx
import { startQuery, type Todo } from './graphql';

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo); // this todo again, by its key: a request of its own, sent when Details mounts
  return <p>{todo.text} by {more.author.name}</p>;
}

// src/Selected.tsx
import { Details } from './Details';
import { startQuery } from './graphql';

export function Selected({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Details todo={todo} />;
}
```

```graphql
query DetailsQuery($id: ID!, $keyed: Boolean!) {
  node_ddac779b: node(id: $id) @include(if: $keyed) { id ... on Todo { author { id name } } }
}
query SelectedQuery($id: ID!) { todo_ddac779b: todo(id: $id) { id ...Details_todo } }
fragment Details_todo on Todo { id text }
```

- Reads of `todo` itself stay in the parent's query (`text` above); reads of `more` are Details' own.
- The request is cached, refetched and suspends like any query: `startQuery(todo, { requestPolicy })`
  takes a query's options; `refetch(more)`, `errorsOf(more)` and `isStale(more)` are those of
  Details' own query.
- The object is asked by `node(id:)` when its type implements `Node`, else by the Query field the
  config's `refetch` names (`refetch: { Board: 'board' }`). A type with neither, or with no key, is
  TACTIQL1348, with the config line when a Query field fits. A union is asked by `node(id:)`, a fragment
  per member, when every member implements `Node`; TACTIQL1348 names a member that does not.
- It is a hook: in a callback of a list it is TACTIQL1348. Render each item with a component of its
  own. A hook of the project may call it (`function useMore(todo: Todo) { return startQuery(todo); }`).

## Only where it is shown: a part behind a guard

A guard the query cannot compute (query data, state of the row) leaves what it covers in the
list's query, fetched for every row (TACTIQL1342). With `startQuery(todo)` in the part, the list
fetches the key, and a row asks only when it shows the part.

```tsx
// src/Rows.tsx
import { useState } from 'react';
import { startQuery, type Todo } from './graphql';

export function Rows() {
  const todos = startQuery().todos();
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}

function Row({ todo }: { todo: Todo }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button onClick={() => setOpen(!open)}>{todo.text}</button>
      {open && <Details todo={todo} />}
    </li>
  );
}

function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo); // asked when a row opens, by the row's key
  return <p>by {more.author.name}</p>;
}
```

- Without a guard, in every row, it is one request per row, each as its row mounts: `tactiql check`
  and a dev server (Vite, Next.js, the unplugin's watch modes) note it (TACTIQL1349), once, on the
  compile that brings it, a definition's list too (`api.fetch(definition)` in a server component).
  Reading `todo` itself in the part instead asks it with the list.
- The operations snapshot and `tactiql diff` say it on the operation: `# asked once per item of todos
  that renders Details`; a parent that hands two different objects per row to it says `asked 2
  times (todo, todo.parent) per item of todos`. A change to that line is a change of cost.
- The note is on the element that renders the component (`<Details todo={todo} />`), in the row's
  own component when the list renders one, also when a hook of it (`useMore(todo)`) does the read.

## While the object is not on the server yet

While `todo` is an optimistic object (its key from `temporaryId()`), nothing is sent: Details
suspends until the mutation's answer gives the object its key, then asks it by that key. When the
mutation fails, the optimistic row goes away with Details in it; when the parent unmounts first,
nothing is asked. A mutation whose result is this todo updates both queries, as it does any
query holding it.

## What it is not

- Not a second copy of the parent's query: only what is read from `more` is asked, by the key.
- Not a way to delay a part of one response: that is `<Later>` (`tactiql agents later-parts`), one
  request in parts when the server answers `@defer`.
- A component given only the object's key fields (`{ todo.id }` read, nothing else) fetches
  nothing a guard would save: no TACTIQL1342 note for it.
