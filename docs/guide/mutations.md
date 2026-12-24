# Mutations

Call a mutation, show that it is running, and update the screen before the server answers.
Queries on screen that show a changed object are updated for you.

- [Run a mutation](#run-a-mutation) and [show its pending state](#pending-state-useaction)
- Show the change at once: [optimistic updates](#optimistic-updates), [`patch`](#objects-the-result-does-not-return-patch)
- Add to or remove from a list: [`insert` and `remove`](#lists-remove-and-insert)
- What is refetched afterwards: [The cache](cache.md)

## Run a mutation

Call `startMutation()` while rendering. It returns an object with one method per mutation. Call
the method in an event handler and read the result after the `await`.

```tsx
// src/AddTodo.tsx
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation();

  async function onSubmit(text: string) {
    const todo = await mutation.addTodo({ text: text.trim() });
    console.log(todo.id, todo.text); // reads after the await select fields
  }

  return <button onClick={() => onSubmit('Write the docs')}>Add</button>;
}
```

As with queries, the fields you read are the fields you ask for:

```graphql
mutation AddTodo_onSubmit_addTodoMutation($text: String!) {
  addTodo(text: $text) {
    __typename
    id
    text
  }
}
```

Every query on screen that shows this todo is updated from the result. Queries that show a list
of todos, or a field the result lacks, are [asked again](cache.md#what-a-mutation-asks-again).

A few rules:

- Arguments can be any expression. They are evaluated once, when the call runs.
- A field with arguments that you read from the result, such as `todo.comments({ first })`, is
  part of the same request. Compute its values before the call.
- Pass the result to a component and its fields are selected too, as with query data.
- Call the method directly on the object. `const add = mutation.addTodo` is an error. You can pass
  `mutation` itself to a child as a prop.
- To share a mutation, return a function from a hook:
  `return (text: string) => mutation.addTodo({ text })`. What the hook's callers read from the
  result is selected.

### What a mutation call takes and returns

`mutation.addTodo(args, options?)`:

| Option | What it does |
| --- | --- |
| `optimistic` | Values to show while the mutation runs. See [Optimistic updates](#optimistic-updates) |
| `patch` | Changes to objects the result does not return. See [`patch`](#objects-the-result-does-not-return-patch) |
| `remove` | Objects to hide from lists. See [Lists](#lists-remove-and-insert) |
| `insert` | An object to show in a list. See [Lists](#lists-remove-and-insert) |
| `refetch` | `false`, or the types whose queries are asked again on success. See [The cache](cache.md#choose-what-is-asked-again) |
| `context` | urql's operation context for this request: `fetchOptions`, `url` and so on |

The call resolves to the mutation field's value, here the `Todo`. It rejects with urql's
`CombinedError` when the request fails, when the response has GraphQL errors (also with partial
data), or when it has neither data nor errors. Optimistic values are taken back first.

A field without arguments takes the options as its only value: `mutation.markAllRead({ optimistic })`.
A misplaced or misspelled option is a type error, or TACTIQL1032 where types are loose.

## Pending state: `useAction`

`useAction(fn)` returns a function to call, whether it is running, and the error of its last call.
It works in React and Preact.

```tsx
// src/SaveTodo.tsx
import { startMutation, useAction } from './graphql';

export function SaveTodo({ text }: { text: string }) {
  const mutation = startMutation();
  const [save, saving, error] = useAction(async (value: string) => (await mutation.addTodo({ text: value })).id);
  return (
    <p>
      <button disabled={saving} onClick={() => save(text)}>{saving ? 'Saving…' : 'Save'}</button>
      {error && <span role="alert">Could not save. Try again.</span>}
    </p>
  );
}
```

- `save` never rejects. It resolves to what your function returns, or to `undefined` when it threw.
- `error` holds what was thrown and is cleared by the next call. Show users your own text:
  a `CombinedError`'s `message` is written for developers, and its `graphQLErrors` hold the
  server's messages.
- `save` is the same function on every render and always runs the latest version of yours.

Your function can take schema data: `useAction((todo: Todo) => ...)`. You can hand the returned
function to a child, return it from a hook or provide it through context. Kept in a ref or
`useMemo` and called with schema data, it is a compile error: call it directly or pass an id.

Read the result after `await`. `mutation.addTodo({ text }).author` reads from the promise and is
TACTIQL1350. Write `(await mutation.addTodo({ text })).author`.

In React you can use `useTransition` or `useActionState` instead:

```tsx
// src/AddButton.tsx
import { useState, useTransition } from 'react';
import { startMutation } from './graphql';

export function AddButton({ text }: { text: string }) {
  const mutation = startMutation();
  const [pending, startTransition] = useTransition();
  const [failure, setFailure] = useState<string>();
  const add = () =>
    startTransition(async () => {
      try {
        await mutation.addTodo({ text });
        setFailure(undefined);
      } catch (error) {
        setFailure((error as Error).message);
      }
    });
  return <button disabled={pending} onClick={add} title={failure}>{pending ? 'Adding…' : failure ? 'Retry' : 'Add'}</button>;
}

// src/AddForm.tsx
import { useActionState } from 'react';
import { startMutation } from './graphql';

export function AddForm() {
  const mutation = startMutation();
  const [error, submit, pending] = useActionState(async (_: string | null, form: FormData) => {
    try {
      await mutation.addTodo({ text: String(form.get('text')) });
      return null;
    } catch (failure) {
      return (failure as Error).message;
    }
  }, null);
  return <form action={submit}><input name="text" /><button disabled={pending}>Add</button>{error && <p>{error}</p>}</form>;
}
```

## Optimistic updates

Give the call an `optimistic` value to show the change before the server answers. Every query on
screen that has the object shows it at once. The server's values replace it when they arrive. If
the mutation fails, the change is taken back and the call rejects.

The value has the shape of what the mutation returns:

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

```graphql
mutation TodoRow_toggle_toggleTodoMutation($id: ID!) {
  toggleTodo(id: $id) {
    __typename
    id
    status
  }
}
```

| The mutation returns | Write |
| --- | --- |
| The object | Its key fields (`id`) and the fields that change. An interface or union also needs `__typename` |
| A payload around it | The path to the object: `{ todo: { id, text } }` |
| A scalar | The objects it changes, each with `__typename` and its key. For several, a list or `ids.map((id) => ({ ... }))` |

With a payload, the change is also taken back when the answer has `null` or another object in that
place, as when validation fails. Read `userErrors` from the result to say why.

### What you can write as a value

The compiler has to see the fields, so write object literals in the call. A variable, a spread or a
function that builds the object is an error (TACTIQL1070 to TACTIQL1075 name the place).

| Value | Where it works |
| --- | --- |
| `{ id: todo.id, status: 'DONE' }` | Everywhere |
| `done ? { ... } : { ... }`, `ok && { ... }`, `a ?? b` | Everywhere. Each branch is checked |
| `null` | Clears a nested object |
| A list of scalars, `tags: ['urgent']` | Replaces the whole list |
| The same list, filtered or reordered: `todo.labels.filter(...)`, `.toSorted(...)` | A list of objects with keys, on a patched object |
| Query data, `author: query.viewer` | A nested object of an inserted value |

To add a new object to a list, use [`insert`](#lists-remove-and-insert).

A nested object needs its own `id`. Where a query has `null` and you write an object, such as the
author of an unassigned todo, it shows if you wrote every field that query reads of it.

If the value changes nothing on screen, the development console warns. The usual causes are a wrong
`id` or a typo in a field.

### Lists without key fields, and fields with arguments

Items of a list like `reactions` have no `id`, so they cannot be changed one by one. Write the
whole list, with every field your app reads of its items:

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

**A single object without a key**, such as a connection, is patched: fields you write change and the
others stay. `labels: { totalCount: count + 1 }` changes the count and leaves the nodes alone.

**A field with arguments** is written by its name: `avatar: url`. If your app reads it with several
sets of arguments, write a function of them: `avatar: (args) => urlFor(args.size)`. It works for
fields that return a scalar or objects without keys.

If a component passes that argument from a variable, the mutation's result cannot carry the field.
That query is asked again once after the mutation. With `refetch: false` on [the
call](#lists-remove-and-insert), it keeps your value until its next answer (TACTIQL1371 warns).

## Objects the result does not return: `patch`

A mutation often changes a count or total that its result does not include. Write those with
`patch`, next to any other option:

```tsx
// src/DoneButton.tsx
import { startMutation, startQuery, type Todo } from './graphql';

export function DoneButton({ todo }: { todo: Todo }) {
  const query = startQuery();
  const mutation = startMutation();
  const done = () =>
    mutation.toggleTodo(
      { id: todo.id },
      {
        optimistic: { id: todo.id, status: 'DONE' },
        // toggleTodo returns the todo: the viewer's count and the root's are not in it.
        patch: [
          { __typename: 'User', id: query.viewer.id, todoCount: query.viewer.todoCount - 1 },
          { __typename: 'Query', openCount: query.openCount - 1 },
        ],
      },
    );
  return (
    <button disabled={todo.status === 'DONE'} onClick={done}>
      Done ({query.openCount} open, {query.viewer.todoCount} yours)
    </button>
  );
}
```

Each object has `__typename` and its key fields. `Query` has no key: use it for fields of the query
root, such as `{ __typename: 'Query', openCount }`. A patch cannot write fields with arguments.

The patch shows while the mutation runs and is taken back if it fails. On success, each query that
shows a patched field is asked again unless the result has that field. Your value stays on screen
until the answer is in. `tactiql print` lists the queries each field reaches:

```text
$ tactiql print DoneButton_done_toggleTodoMutation
...
# patch of toggleTodo: shown while it runs, taken back if it fails; on success the queries that show a field it writes are asked again
#   User.todoCount: read by DoneButtonQuery
#   Query.openCount: read by DoneButtonQuery
```

With `refetch: false`, as in [Choose what is asked again](cache.md#choose-what-is-asked-again),
nothing is asked and your value stays until the query's next answer. Use it only when you know the
value is the server's.

On a mutation that returns a scalar, `optimistic` already does this. Using both is TACTIQL1125.

## Lists: `remove` and `insert`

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
      // The server puts a new todo first, as at: 'start' does: nothing to ask again.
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

- To hide it from one list only, use `remove: { from, value }`. `from` is a list read from query
  data or a feed. The [labels example](#connections-and-edges) removes a label from one issue.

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

You can also insert into a list that a [definition](definitions.md#queries-outside-components)
returned:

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

### What is asked again after an insert

By default the list is asked again to confirm the row's place. `refetch` changes that:

| The call | The list you inserted into | Other queries the result touches |
| --- | --- | --- |
| no `refetch` | asked again | asked again as [the cache's rules](cache.md#what-a-mutation-asks-again) say |
| `refetch: []` | asked again | left alone |
| `refetch: false` | left alone | left alone |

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

### Connections and edges

For a connection, `into` and `from` can be the connection, its `nodes` or its `edges`. The object
that holds the connection needs a key.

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
A list that shows them is asked again after the mutation, also with `refetch: false`, as in [the
section above](#what-is-asked-again-after-an-insert) (TACTIQL1363).

If the page reads a field of the edge itself, such as `starredAt`, give it in `edge`:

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

### Feeds

An insert at the start of a [`startPages()` feed](pagination.md#pagination) shows on its first page.
One at the end shows only when every page is loaded. While `hasMore` is true, the item appears when
its page loads.

After a removal, a feed paged by offset asks for the affected page again at the next `loadMore()`,
because the server's rows moved up.

### Reorder a list

Sort the list by a field and patch that field. For drag-to-reorder, give each item a `position`:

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

## Client state

Selections, drafts and rows that are not saved yet have [a page of their own](client-state.md).

## Details

**Overlapping mutations.** The last call wins a field, whatever order the answers come in, and each
change is taken back on its own. If the answers came in another order than the calls, the queries
that show the field are asked once more. With `refetch: false` they are not, and the last call's
result stays until their next answer.

**Older answers.** A refetch that was already on its way does not bring the old value back. Your
change stays until the query has data from after the mutation. A first load that started before the
mutation is asked once more if its answer is older.

**Failures.** A failed mutation without data refetches nothing. If it may still have changed
something on the server, call [`refetch(query)`](queries.md#refetching).

**Scalar results.** A mutation that returns a scalar, with no `optimistic`, `patch`, `remove` or
`refetch`, changes nothing on screen and refetches nothing. The development console says so.

**Acting on a row that is still being inserted.** You can delete or rename a new row before the
server answers. The change shows at once, and its request waits for the real id. If the insert
fails, the waiting mutation is not sent and its call rejects. This holds for the client's latest
256 inserts. An older temporary id is sent as it is.

**Feeds that cannot be found.** If you keep a feed in a store and insert into it, the compiler cannot
check the value and says so (TACTIQL1276).

**A null argument.** A list read with an argument left out and one read with `null` count as two
lists, unless the schema gives the argument a default.

**Options must be written in the call.** An options object in a variable or a spread is TACTIQL1070 when
its type allows `optimistic`, `patch`, `remove` or `insert`. Spreading `{ context }` is fine.

**With Graphcache**, its own `optimistic` and `updates` config keep working next to these options.
Graphcache may ask a query again itself, whatever `refetch` says. See
[The cache](cache.md#opting-in-to-the-normalized-cache).

---

Next: [The cache](cache.md) · [All guides](README.md)
