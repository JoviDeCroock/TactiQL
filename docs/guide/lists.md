# Changing lists

Take a row out of a list or add one before the server answers. This page builds on
[Mutations](mutations.md).

On this page:

- [Remove and insert](#remove-and-insert), and
  [what is asked again](#what-is-asked-again-after-an-insert) afterwards
- [Connections and edges](#connections-and-edges): `nodes`, `edges` and `totalCount`
- [Feeds](#feeds) that load page by page
- [Reorder a list](#reorder-a-list)
- [Lists whose items have no id](#lists-whose-items-have-no-id)
- [Details](#details): edges with fields, lists from a definition

## Remove and insert

`remove` hides an object from lists while the mutation runs. `insert` shows a new one. Both are
taken back if the mutation fails.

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
      // The server also puts a new todo first, so nothing needs to be asked again.
      { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer }, at: 'start' }, refetch: false },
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

A click on Add shows the row at once with a temporary id. The server's todo takes its place.

### Remove an object

- `remove: todo` hides it from every list on screen. It also takes an array.
- Without the object at hand, name it by type and key:

```tsx
// src/DeleteTodo.tsx
import { startMutation } from './graphql';

export function DeleteTodo({ id }: { id: string }) {
  const mutation = startMutation();
  return <button onClick={() => mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })}>Delete</button>;
}
```

- To hide it from one list only, use `remove: { from, value }`, as [the labels
  sample](#connections-and-edges) does to take a label off one issue. `from` is a list read from query
  data or a feed.

### Insert an object

`insert: { into, value, at }` takes three things:

- **`into`** is the list, written as you read it: `query.todos({ limit })`, `todo.comments({ first: 20 })`,
  a feed from `startPages()`, or a `const` that holds one of these. A list you built yourself, such
  as a filtered copy, is TACTIQL1127.
- **`value`** has the key fields and every field that components read of the list's items. Use
  `temporaryId()` for the new `id`, and `null` or `[]` for what is empty. A missing field is
  TACTIQL1129, which names the component that reads it. The value can also be an object from a query.
- **`at`** is `'start'` (the default) or `'end'`.

The new row shows in every query that reads the same list with the same argument values. Lists with
other arguments show it after they are refetched. When the server answers, its object takes the
row's place. If the answer has `null` there, the row is removed.

### What is asked again after an insert

By default the list is asked again to confirm the row's place. `refetch` changes that:

| The call | The list you inserted into | Other queries the result touches |
| --- | --- | --- |
| no `refetch` | asked again | asked again as [the cache's rules](cache.md#what-a-mutation-asks-again) say |
| `refetch: []` | asked again | left alone |
| `refetch: false` | left alone | left alone |

```tsx
// src/AddRow.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function AddRow() {
  const query = startQuery();
  const mutation = startMutation();
  // The list is asked again to confirm the row. No other query is.
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, status: 'OPEN' } }, refetch: [] });
  return <button onClick={() => add('Another one')}>Add ({query.todos({ limit: 10 }).length})</button>;
}
```

Use `refetch: false` when the server puts the object where `at` does, as for a chat message. The
row stays there until the list is next asked. In development, the console warns if that answer has
the object somewhere else.

```text
$ tactiql print TodoLines_add_addTodoMutation
...
# after addTodo: refetch: false, so no query is asked again:
#   Query.todos: not asked again: you said refetch: false; the row is at the start until the list is next asked
```

The list is asked anyway where the result cannot fill the row (TACTIQL1360): the mutation returns no
object of the list's type, or two of them, or the list reads a field with arguments. The same
happens for an insert at the end of a list whose `first` is already full.

## Connections and edges

For a connection, `into` and `from` can be the connection, its `nodes` or its `edges`. The object
that holds the connection needs a key. This sample uses a part of GitHub's schema, where
`addLabelsToLabelable` and `removeLabelsFromLabelable` return the issue:

```graphql schema
# a part of GitHub's schema
extend type Query {
  repository(owner: String!, name: String!): Repository
}

type Repository implements Node {
  id: ID!
  issue(number: Int!): Issue
  labels(first: Int): LabelConnection
}

type Issue implements Node {
  id: ID!
  labels(first: Int): LabelConnection
}

type LabelConnection {
  nodes: [Label]
  totalCount: Int!
}
```

```tsx
// src/IssueLabels.tsx
import { startMutation, startQuery } from './graphql';

export function IssueLabels({ number }: { number: number }) {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  const issue = repository?.issue({ number });
  const all = repository?.labels({ first: 50 })?.nodes ?? [];
  if (!issue) return null;
  const labels = issue.labels({ first: 10 });
  return (
    <div>
      <p>{labels?.totalCount ?? 0} labels</p>
      <ul>
        {(labels?.nodes ?? []).map((label) => label && (
          <li key={label.id}>
            {label.name}{' '}
            <button onClick={() => mutation.removeLabelsFromLabelable(
              { input: { labelableId: issue.id, labelIds: [label.id] } },
              { remove: { from: issue.labels({ first: 10 })?.nodes, value: label } },
            )}>Remove</button>
          </li>
        ))}
      </ul>
      {all.map((label) => label && (
        <button key={label.id} style={{ color: `#${label.color}` }} onClick={() => mutation.addLabelsToLabelable(
          { input: { labelableId: issue.id, labelIds: [label.id] } },
          { insert: { into: issue.labels({ first: 10 })?.nodes, value: label } },
        )}>{label.name}</button>
      ))}
    </div>
  );
}
```

The row shows at once, but `totalCount` and `pageInfo` stay as they are until the server answers.
A list that shows them is asked again after the mutation, also with
[`refetch: false`](#each-form-of-refetch-with-a-list) (TACTIQL1363).

## Feeds

An insert at the start of a [`startPages()` feed](pagination.md#pagination) shows on its first page.
One at the end shows only when every page is loaded. While `hasMore` is true, the item appears when
its page loads.

After a removal, a feed paged by offset asks for the affected page again at the next `loadMore()`,
because the server's rows moved up.

## Reorder a list

Sort the list by a field and patch that field. For drag-to-reorder, give each item a `position`:

```graphql schema
# added to the Todos schema
extend type Todo {
  position: Float!
}

extend type Mutation {
  moveTodo(id: ID!, position: Float!): Todo!
}
```

```tsx
// src/SortedTodos.tsx
import { startMutation, startQuery, type Todo } from './graphql';

export function SortedTodos() {
  const todos = startQuery().todos({ limit: 50 });
  const mutation = startMutation();
  // Between two items, or above the first one.
  const move = (todo: Todo, before: Todo | undefined, after: Todo) => {
    const position = before ? (before.position + after.position) / 2 : after.position - 1;
    mutation.moveTodo({ id: todo.id, position }, { optimistic: { id: todo.id, position } });
  };
  // The list sorts what it shows.
  const sorted = todos.toSorted((a, b) => a.position - b.position);
  return (
    <ul>
      {sorted.map((todo, index) => (
        <li key={todo.id}>
          {todo.text}
          <button disabled={index === 0} onClick={() => move(todo, sorted[index - 2], sorted[index - 1]!)}>Up</button>
        </li>
      ))}
    </ul>
  );
}
```

## Lists whose items have no id

Items of a list like `reactions` have no `id`, so they cannot be changed one by one. Write the
whole list, with every field your app reads of its items:

```graphql schema
# added to the Todos schema
extend type Todo {
  reactions: [Reaction!]!
}

extend type Mutation {
  react(todoId: ID!, emoji: String!): Todo!
}

type Reaction {
  emoji: String!
  count: Int!
  viewerHasReacted: Boolean!
}
```

```tsx
// src/Reactions.tsx
import { startMutation, type Todo } from './graphql';

export function Reactions({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const toggle = (emoji: string) => {
    const mine = todo.reactions.some((r) => r.emoji === emoji && r.viewerHasReacted);
    return mutation.react({ todoId: todo.id, emoji }, {
      optimistic: {
        id: todo.id,
        reactions: [
          ...todo.reactions.map((r) => r.emoji === emoji
            ? { emoji: r.emoji, count: r.count + (mine ? -1 : 1), viewerHasReacted: !mine }
            : { emoji: r.emoji, count: r.count, viewerHasReacted: r.viewerHasReacted }),
          // The first reaction of its kind adds an item.
          ...(todo.reactions.some((r) => r.emoji === emoji) ? [] : [{ emoji, count: 1, viewerHasReacted: true }]),
        ],
      },
    });
  };
  return (
    <span>
      {todo.reactions.map((r) => (
        <button key={r.emoji} onClick={() => toggle(r.emoji)}>{r.emoji} {r.count}{r.viewerHasReacted ? ' (you)' : ''}</button>
      ))}
    </span>
  );
}
```

TACTIQL1370 names a field you left out and the component that reads it. If a component reads an
object with a key inside such an item, the list cannot be written whole (TACTIQL1074).

## Details

### Each form of `refetch` with a list

```tsx
// src/TodoActions.tsx
import { startMutation, startQuery, temporaryId } from './graphql';

export function TodoActions({ limit }: { limit: number }) {
  const query = startQuery();
  const mutation = startMutation();
  // The result is the toggled todo: its patch is all that changes.
  const toggle = (id: string) => mutation.toggleTodo({ id }, { refetch: false });
  // The list is asked again to confirm the row; no other query is.
  const add = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } }, refetch: [] });
  // The list, and the queries that can hold a User.
  const addMine = (text: string) =>
    mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer } }, refetch: ['User'] });
  // A Boolean says nothing of what changed: the queries that can hold a Todo ask again.
  const drop = (id: string) => mutation.deleteTodo({ id }, { refetch: ['Todo'] });
  return (
    <ul>
      {query.todos({ limit }).map((todo) => (
        <li key={todo.id}>
          <button onClick={() => toggle(todo.id)}>{todo.status}</button> {todo.text} <button onClick={() => drop(todo.id)}>Delete</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add</button> <button onClick={() => addMine('Mine')}>Add mine</button>
      </li>
    </ul>
  );
}
```

### A list from a definition

You can also insert into a list that a [definition](definitions.md#queries-outside-components)
returned. The part with `api.live()` needs `signals: true` in the config, as in [Queries as
signals](signals.md):

```tsx
// src/todoLists.ts
import { signal } from '@preact/signals-core';
import { Client, cacheExchange, fetchExchange } from 'urql';
import { connect, defineQuery, temporaryId } from './graphql';

export const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });
/** An object of lists: the todos are one member. */
export const page = defineQuery((query, limit: number) => ({ todos: query.todos({ limit }), viewer: query.viewer }));
/** One list, as signals. */
export const recent = defineQuery((query, limit: number) => query.todos({ limit }));
const api = connect(client);
export const limit = signal(10);
export const current = api.live(recent, limit);
export const texts = () => current.data.value?.map((todo) => todo.text) ?? [];
export const addRecent = (text: string) =>
  api.mutation.addTodo({ text }, { insert: { into: current.data.value!, value: { id: temporaryId(), text, status: 'OPEN' } } });

// src/TodoPanel.tsx
import { startMutation, startQuery, temporaryId } from './graphql';
import { page } from './todoLists';

export function TodoPanel() {
  const data = startQuery(page, 10);
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: data.todos, value: { id: temporaryId(), text, status: 'OPEN' } } });
  return (
    <div>
      <p>{data.viewer.name}</p>
      <ul>{data.todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
      <button onClick={() => add('Another one')}>Add</button>
    </div>
  );
}
```

### An edge with a field of its own

If the page reads a field of the edge itself, such as `starredAt`, give it in `edge`. This is GitHub's `addStar`:

```tsx
// src/Stargazers.tsx
import { startMutation, startQuery } from './graphql';

export function Stargazers() {
  const query = startQuery();
  const mutation = startMutation();
  const repository = query.repository({ owner: 'octo', name: 'hello' });
  if (!repository) return null;
  const viewer = query.viewer;
  const star = () =>
    mutation.addStar(
      { input: { starrableId: repository.id } },
      { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } } },
    );
  return (
    <ul>
      {(repository.stargazers({ first: 5 }).edges ?? []).map((edge) => edge && (
        <li key={edge.node.id}>{edge.node.name} since {edge.starredAt}</li>
      ))}
      <li>
        <button onClick={star}>Star as {viewer.name}</button>
      </li>
    </ul>
  );
}
```

### Other cases

**Acting on a row that is still being inserted.** You can delete or rename a new row before the
server answers. The change shows at once, and its request waits for the real id. If the insert
fails, the waiting mutation is not sent and its call rejects.

**Feeds that cannot be found.** If you keep a feed in a store and insert into it, the compiler cannot
check the value and says so (TACTIQL1276).

**A null argument.** A list read with an argument left out and one read with `null` count as two
lists, unless the schema gives the argument a default.

---

Next: [The cache](cache.md) · [All guides](README.md)
