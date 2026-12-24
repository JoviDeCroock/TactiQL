# Mutations

Call a mutation, show that it is running, and update the screen before the server answers.
Queries on screen that show a changed object are updated for you.

- [Run a mutation](#run-a-mutation) and [show its pending state](#pending-state-useaction)
- Show the change at once: [optimistic updates](#optimistic-updates), [`patch`](#objects-the-result-does-not-return-patch)
- [Add to and remove from lists](#add-to-and-remove-from-lists)
- [Details](#details): the forms of a value, React's own hooks, overlapping calls
- What is refetched afterwards: [The cache](cache.md)
- Selections and drafts the server does not know about: [Client state](client-state.md)

## Run a mutation

Call `startMutation()` while rendering. It returns an object with one method per mutation. Call
the method in an event handler and read the result after the `await`.

```tsx
// src/AddTodo.tsx
import { startMutation } from './graphql';

export function AddTodo() {
  const mutation = startMutation();

  async function onSubmit(text: string) {
    try {
      const todo = await mutation.addTodo({ text: text.trim() });
      console.log(todo.id, todo.text); // reads after the await select fields
    } catch {
      alert('Could not add. Try again.');
    }
  }

  return <button onClick={() => onSubmit('Write the docs')}>Add</button>;
}
```

Click the button: the todo is saved, and every list of todos on screen shows it. If the request
fails, the call rejects. [`useAction`](#pending-state-useaction) replaces the `try` and tells you
when to show a pending state.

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

Pass the result to a component and its fields are selected too, as with query data.

### What a mutation call takes and returns

`mutation.addTodo(args, options?)`:

| Option | What it does |
| --- | --- |
| `optimistic` | Values to show while the mutation runs. See [Optimistic updates](#optimistic-updates) |
| `patch` | Changes to objects the result does not return. See [`patch`](#objects-the-result-does-not-return-patch) |
| `remove` | Objects to hide from lists. See [Lists](lists.md#remove-and-insert) |
| `insert` | An object to show in a list. See [Lists](lists.md#remove-and-insert) |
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

In React, `useTransition` and `useActionState` work too: see [the samples](#with-usetransition-or-useactionstate).

## Optimistic updates

Give the call an `optimistic` value to show the change before the server answers. Every query on
screen that has the object shows it at once. The server's values replace it when they arrive. If
the mutation fails, the change is taken back and the call rejects.

The value has the shape of what the mutation returns. This sample shows the three shapes:

```graphql schema
# added to the Todos schema
extend type Mutation {
  renameTodo(id: ID!, text: String!): RenamePayload!
  archiveTodo(id: ID!): Boolean!
}

type RenamePayload {
  todo: Todo
  userErrors: [String!]!
}
```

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

Write the value as an object literal in the call, so that the compiler sees its fields. [What you can write
as a value](#what-you-can-write-as-a-value) lists the forms it accepts.

## Objects the result does not return: `patch`

A mutation often changes a count or total that its result does not include. Write those with
`patch`, next to any other option. Here the viewer has a count of their own:

```graphql schema
# added to the Todos schema
extend type User {
  todoCount: Int!
}
```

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

## Add to and remove from lists

Pass `remove: todo` to hide a row at once. If the mutation fails, the row comes back.

```tsx
// src/DeleteButton.tsx
import { startMutation, type Todo } from './graphql';

export function DeleteButton({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  return <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: todo })}>Delete</button>;
}
```

To show a new row at once, pass `insert`. [Changing lists](lists.md) has the samples, also for
connections, feeds and reordering.

## Details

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

To add a new object to a list, use [`insert`](lists.md#remove-and-insert).

A nested object needs its own `id`. Where a query has `null` and you write an object, such as the
author of an unassigned todo, it shows if you wrote every field that query reads of it.

If the value changes nothing on screen, the development console warns. The usual causes are a wrong
`id` or a typo in a field.

### With `useTransition` or `useActionState`

In React you can use `useTransition`, or `useActionState` from React 19, instead:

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
      } catch {
        setFailure('Could not add. Try again.');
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
    } catch {
      return 'Could not add. Try again.';
    }
  }, null);
  return <form action={submit}><input name="text" /><button disabled={pending}>Add</button>{error && <p>{error}</p>}</form>;
}
```

### Calling a mutation

- Arguments can be any expression. They are evaluated once, when the call runs.
- A field with arguments that you read from the result, such as `todo.comments({ first })`, is
  part of the same request. Compute its values before the call.
- Call the method directly on the object. `const add = mutation.addTodo` is an error. You can pass
  `mutation` itself to a child as a prop.
- To share a mutation, return a function from a hook:
  `return (text: string) => mutation.addTodo({ text })`. What the hook's callers read from the
  result is selected.

Your function can take schema data: `useAction((todo: Todo) => ...)`. You can hand the returned
function to a child, return it from a hook or provide it through context. Kept in a ref or
`useMemo` and called with schema data, it is a compile error: call it directly or pass an id.

Read the result after `await`. `mutation.addTodo({ text }).author` reads from the promise and is
TACTIQL1350. Write `(await mutation.addTodo({ text })).author`.

### Other cases

**A `patch` without a refetch.** With `refetch: false`, as in [Choose what is asked again](cache.md#choose-what-is-asked-again),
nothing is asked and your value stays until the query's next answer. Use it only when you know the
value is the server's.

On a mutation that returns a scalar, `optimistic` already does this. Using both is TACTIQL1125.

**A single object without a key**, such as a connection, is patched: fields you write change and the
others stay. `labels: { totalCount: count + 1 }` changes the count and leaves the nodes alone.

**A field with arguments** is written by its name: `avatar: url`. If your app reads it with several
sets of arguments, write a function of them: `avatar: (args) => urlFor(args.size)`. It works for
fields that return a scalar or objects without keys.

If a component passes that argument from a variable, the mutation's result cannot carry the field.
That query is asked again once after the mutation. With `refetch: false` on [the
call](cache.md#choose-what-is-asked-again), it keeps your value until its next answer (TACTIQL1371 warns).

**Overlapping mutations.** The last call wins a field, whatever order the answers come in, and each
change is taken back on its own. If the answers came in another order than the calls, the queries
that show the field are asked once more. With [`refetch: false`](cache.md#choose-what-is-asked-again) they are not, and the
last call's result stays until their next answer.

**Older answers.** A refetch that was already on its way does not bring the old value back. Your
change stays until the query has data from after the mutation. A first load that started before the
mutation is asked once more if its answer is older.

**Failures.** A failed mutation without data refetches nothing. If it may still have changed
something on the server, call [`refetch(query)`](loading.md#refetching).

**Scalar results.** A mutation that returns a scalar, with no `optimistic`, `patch`, `remove` or
`refetch`, changes nothing on screen and refetches nothing. That call is a warning (TACTIQL1374):
say what it changes, or that it changes nothing the app shows: `refetch: false`, see
[Choose what is asked again](cache.md#choose-what-is-asked-again).

**Options must be written in the call.** An options object in a variable or a spread is TACTIQL1070 when
its type allows `optimistic`, `patch`, `remove` or `insert`. Spreading `{ context }` is fine.

**With Graphcache**, its own `optimistic` and `updates` config keep working next to these options.
Graphcache may ask a query again itself, whatever `refetch` says. See
[The cache](cache.md#opting-in-to-the-normalized-cache).

---

Next: [Changing lists](lists.md) · [All guides](README.md)
