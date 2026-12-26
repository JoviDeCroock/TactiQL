# tactiql agents mutations: changing data, optimistic updates, lists

`startMutation()` (while rendering) returns an executor: `await mutation.addTodo({ text })` is one operation that
selects what the call reads from its result and its `optimistic` value writes. The result patches the queries
on screen that show its objects. Call fields directly (`const add = mutation.addTodo` is TACTIQL1010). Run it from a handler with
`useAction()`: `[run, pending, error]`, and a failure is `error`, not an unhandled rejection.

## What refetches after it: `tactiql print <mutation>`

A mounted query that holds the objects the result returns, and reads nothing of them the result lacks, is
updated from the result and not asked again. One with a list of a type in the result, or a link to it from an object it is not
reached through by key, is asked again by itself. Ask before guessing:

```
$ tactiql print setStatus
# after setStatus, with urql's document cache (mounted queries):
#   BellMenuQuery: asked again: link to Ticket from Notification
#   TicketPageQuery: updated from the result (asked again when the result sets Ticket.assignee to another object than it has, carrying less of it than the query reads)
#   QueueQuery: asked again: list of Ticket
```

- `--json`: `afterMutation`. At run time `requestLog` shows the same: reason `mutation` with `cause.rule`
  (`list of Ticket`, `link to Ticket`, `reads Ticket.timeline`), and the mutation's entry lists in `skipped` what
  its result patched.
- The `refetch` option is for that call only: `refetch: false` asks nothing again (the patch is enough),
  `refetch: ['Todo']` asks exactly the queries that can hold those types. Return the changed fields instead of
  widening `refetch`: what the result carries, the screen shows without a request. A query whose list's filter and order do not depend on some fields of its items says so where it is written, `startQuery({ stableUnder: ['text'] })` or `defineQuery(fn, { stableUnder: ['text'] })`: a mutation that changes only those fields of items the list holds patches it and asks nothing, and every mutation that returns the type carries what the list shows. `cause.rule` names the field when it does ask (`list of Todo (Todo.status is not in stableUnder)`); a field the list's field takes as an argument never counts (`the list is filtered by status`). In development, a list that comes back with other items or in another order after it was left alone names the declared field that changed it. A variable, a spread or a field the items do not have is TACTIQL1373.
- An object is patched by its key (`id`, or the config's `keys`: `{ Repository: ['nameWithOwner'] }`, `null`: none; key fields tell it apart from every other one of its type anywhere, not only from its siblings: `ReactionGroup` by `content` is `null`). Without one, the document cache asks the queries that can hold its type again and Graphcache keeps it inside its holder (`tactiql check` notes the ones queries select; `embedKeyless: true` says they are embedded on purpose, except a type with a field of type `ID`, which needs its key or `null`). An error type (no key, name ending in `Error`) returned from a union asks only the queries that show one or have a field of exactly that type.

## Optimistic values

```tsx
// src/TodoRow.tsx
import { startMutation, type Todo } from './graphql';

export function TodoRow({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  // toggleTodo returns the Todo: the value is the object, with its id.
  const toggle = () =>
    mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status: done ? 'OPEN' : 'DONE' } });
  // renameTodo returns { todo, userErrors }: the value is the path to the todo inside it.
  const rename = (text: string) => mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
  // archiveTodo returns a Boolean: the value names the object it changes, with its type.
  const archive = () => mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, status: 'DONE' } });
  return (
    <span>
      <input type="checkbox" checked={done} onChange={toggle} /> {todo.text}{' '}
      <button onClick={() => rename(todo.text.toUpperCase())}>Shout</button> <button onClick={archive}>Archive</button>
    </span>
  );
}
```

- Write the value as an object literal in the call, field by field (TACTIQL1070). A value that depends on a
  condition is a choice between literals: `member ? { id: member.id, name: member.name } : null`, `c && {...}`.
- An object needs its key fields (TACTIQL1071); an interface or union result `__typename: 'Todo'` or `x.__typename`
  (TACTIQL1072). Keyed lists change with `insert`/`remove` (TACTIQL1074); keyless ones are written whole (TACTIQL1370).
- Objects the result does not return (a count on the viewer, the root's `openCount`): `patch: [{ __typename:
  'User', id, todoCount }, { __typename: 'Query', openCount }]` beside any mutation; its queries are asked again.
- A mutation returning a scalar names the objects it changes: `{ __typename: 'Todo', id, status }`, or many:
  `unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true }))` (TACTIQL1125).
- It shows at once everywhere the object is; taken back when the mutation fails (the call rejects); the server's
  values stay until every query has data from after the mutation. Overlapping mutations stack.

## Lists: `remove` and `insert`

```tsx
// src/TodoLines.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function TodoLines({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const add = (text: string) =>
    mutation.addTodo(
      { text },
      { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } } },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          {todo.text} <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: todo })}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button>
      </li>
    </ul>
  );
}
```

Where each goes:

- `remove: todo` (an object read from query data, `{ __typename, id }`, or an array) hides it from every list of
  every mounted query and feed. `remove: { from: feed, value }` hides it from that feed only (TACTIQL1126).
- `insert: { into, value, at }` names the list where the code reads it, with the same arguments the reader
  passes: `query.todos({ limit })`, `todo.comments({ first: 20 })` on an object with key fields, or `into: feed`
  (what `startPages()` returned, also through a hook or a prop). A list made in the code (`flatMap`, a filter,
  `?? []` around a definition's result) is in no query (TACTIQL1127); arguments the compiler cannot trace to the
  query are TACTIQL1128. A feed it cannot follow to its `startPages()` is not checked (TACTIQL1276).
- `value` has key fields (`temporaryId()`) and every field the list's readers read, anywhere in the project
  (TACTIQL1129 names the reader); `null` or `[]` for what it has none of yet, a list of literals for a list of
  objects. `at: 'start'` (default) or `'end'`; a feed shows `'end'` only once every page is loaded.
- On success the returned object takes the value's place, then (`tactiql print` says which; Graphcache also asks for new objects):
  no `refetch`: the list is asked (to confirm the row), and the other queries the result touches;
  `refetch: []`: the list is asked (to confirm the row), nothing else;
  `refetch: false`: nothing: the row stays at `at` until the list is next asked (asked anyway: TACTIQL1360, a full `first` list). Reorder: patch a `position`.
- A subscription takes `insert: { into, at }` without `value` (each event's object, the field's or its payload's) and
  `remove: true` (the event's object) / `'Comment'` (the event is its ID) / `{ from: feed }`: nothing is asked, the row stays
  until the list is next asked, and the subscription selects what the list's rows read (one read with a prop: TACTIQL1361;
  events with no such object: TACTIQL1362). A list that grows with events is a `{ previous }` feed, `at: 'end'`.

## Server actions

A mutation run in a server action (`await getApi().mutation.toggleTodo({ id })`) returns the changed object;
the client component that called it applies it with `api.accept(result)` (`tactiql agents server-components`).
