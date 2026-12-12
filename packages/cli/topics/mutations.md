# nogql agents mutations: changing data, optimistic updates, lists

`startMutation()` (while rendering) returns an executor: `await mutation.addTodo({ text })` is one operation that
selects what is read from its result, plus what other queries read on the types it returns, so the result
patches them. Call fields directly (`const add = mutation.addTodo` is NOGQL1010). Run it from a handler with
`useAction()`: `[run, pending, error]`, and a failure is `error`, not an unhandled rejection.

## What refetches after it: `nogql print <mutation>`

A mounted query that holds the objects the result returns, and reads nothing of them the result lacks, is
patched and not asked again. One with a list of a type in the result, or a link to it from an object it is not
reached through by key, is asked again by itself. Ask before guessing:

```
$ nogql print setStatus
# after setStatus, with urql's document cache (mounted queries):
#   BellMenuQuery: asked again: link to Ticket from Notification
#   TicketPageQuery: patched (asked again when the result moves Ticket.assignee to an object it has only the key of)
#   QueueQuery: asked again: list of Ticket
```

- `--json`: `afterMutation`. At run time `requestLog` shows the same: reason `mutation` with `cause.rule`
  (`list of Ticket`, `link to Ticket`, `reads Ticket.timeline`), and the mutation's entry lists in `skipped` what
  its result patched.
- The `refetch` option is for that call only: `refetch: false` asks nothing again (the patch is enough),
  `refetch: ['Todo']` asks exactly the queries that can hold those types. Return the changed fields instead of
  widening `refetch`: what the result carries, the screen shows without a request.
- An object is patched by its key (`id`, or the config's `keys`: `{ Repository: ['nameWithOwner'] }`, `null`: none; key fields tell it apart from every other one of its type anywhere, not only from its siblings: `ReactionGroup` by `content` is `null`). Without one, the document cache asks the queries that can hold its type again and Graphcache keeps it inside its holder (`nogql check` notes those types).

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

- Write the value as an object literal in the call, field by field (NOGQL1070). A value that depends on a
  condition is a choice between literals: `member ? { id: member.id, name: member.name } : null`, `c && {...}`.
- An object needs its key fields (NOGQL1071); an interface or union result `__typename: 'Todo'`, or
  `subject.__typename` of query data in a component serving several types (NOGQL1072). Lists of objects with key
  fields change with `insert`/`remove`, never in the value (NOGQL1074).
- A list of objects without key fields under a keyed object (`reactionGroups`, `todo.reactions`) is written whole:
  `[...xs.map((x) => ({ ... })), ...(c ? [] : [{ ... }])]`, each object with every field the project's queries read
  there (NOGQL1370). A field with arguments returning a scalar or keyless objects is written as one value while the
  project reads it with one set of arguments, else as a function: `reactors: (args) => ({ totalCount: n })`
  (NOGQL1370 names the reads; a new read elsewhere with other arguments makes it ask). One returning keyed objects,
  or in a `patch`, cannot be written (NOGQL1073). A read with a variable argument is asked again once after the
  mutation; with `refetch: false` it keeps the written value (NOGQL1371).
- Objects the result does not return (a count on the viewer, the root's `openCount`): `patch: [{ __typename:
  'User', id, todoCount }, { __typename: 'Query', openCount }]` beside any mutation; its queries are asked again.
- A mutation returning a scalar names the objects it changes: `{ __typename: 'Todo', id, status }`, or many:
  `unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true }))` (NOGQL1125).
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
  every mounted query and feed. `remove: { from: feed, value }` hides it from that feed only (NOGQL1126).
- `insert: { into, value, at }` names the list where the code reads it, with the same arguments the reader
  passes: `query.todos({ limit })`, `todo.comments({ first: 20 })` on an object with key fields, or `into: feed`
  (what `startPages()` returned, also through a hook or a prop). A list made in the code (`flatMap`, a filter,
  `?? []` around a definition's result) is in no query (NOGQL1127); arguments the compiler cannot trace to the
  query are NOGQL1128. A feed it cannot follow to its `startPages()` is not checked (NOGQL1276).
- `value` has key fields (`temporaryId()`) and every field the list's readers read, anywhere in the project
  (NOGQL1129 names the reader); `null` or `[]` for what it has none of yet, a list of literals for a list of
  objects. `at: 'start'` (default) or `'end'`; a feed shows `'end'` only once every page is loaded.
- When the mutation succeeds, the returned object takes the value's place and the list is refetched (the
  server may order it elsewhere). Reordering: patch a `position` field and sort what is shown.

## Server actions

A mutation run in a server action (`await getApi().mutation.toggleTodo({ id })`) returns the changed object;
the client component that called it applies it with `api.accept(result)` (`nogql agents server-components`).
