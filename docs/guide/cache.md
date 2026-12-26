# The cache

After a mutation, TactiQL updates the objects on screen from its result and asks again only for
what the result cannot fill in. There is nothing to set up. This page says which queries are asked
again, and how to change that.

- [What a mutation asks again](#what-a-mutation-asks-again), and how to choose yourself
- [A query's list that a mutation leaves alone](#a-querys-list-that-a-mutation-leaves-alone)
- [Keys](#keys): how the cache tells objects apart
- [Opting in to the normalized cache](#opting-in-to-the-normalized-cache)
- [Details](#details): results that are a union, failures, coming back to a screen

TactiQL runs on urql. By default it uses urql's *document cache*, which stores each query's result
as a whole. A *normalized cache*, which stores one record per object, is opt-in.

## What a mutation asks again

Take a toggle that reads only the new status, and four components on screen:

```tsx
// src/ToggleTodo.tsx
import { startMutation } from './graphql';

export function ToggleTodo({ id }: { id: string }) {
  const mutation = startMutation();
  async function toggle() {
    const { status } = await mutation.toggleTodo({ id });
    console.log(status);
  }
  return <button onClick={toggle}>Toggle</button>;
}

// src/screens.tsx
import { startQuery } from './graphql';

export function TodoStatus({ id }: { id: string }) {
  return <b>{startQuery().todo({ id })?.status}</b>;
}

export function TodoTitle({ id }: { id: string }) {
  return <h1>{startQuery().todo({ id })?.text}</h1>;
}

export function TodoList() {
  return <ul>{startQuery().todos({ limit: 20 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function TodoCount() {
  return <p>{startQuery().openCount} open</p>;
}
```

`tactiql print` tells you what happens to each query:

```text
$ tactiql print ToggleTodo_toggle_toggleTodoMutation
...
#   screens_TodoStatusQuery: updated from the result
#   screens_TodoTitleQuery: asked again when it holds the todo: reads Todo.text
#   screens_TodoListQuery: asked again: list of Todo
...
```

The result has `id` and `status`. That is all `TodoStatus` shows, so it needs no request.
`TodoTitle` shows `text`, which the result lacks. `TodoList` may have gained or lost a todo.
`TodoCount` holds no todo, so nothing tells the cache that it changed. Write it with
[`patch`](mutations.md#objects-the-result-does-not-return-patch).

The rules:

| A query on screen that | After the mutation |
| --- | --- |
| has a list of a type in the result, even an empty one | is asked again |
| shows the returned object, and the result has every field it shows | is updated, with no request |
| shows a field the result lacks, or a field with arguments | is asked again |
| follows a link that now points to another object | is asked again, unless the result has every field it shows there |
| finds the object by its key and another argument, `todo(id:, status:)` | is asked again |
| holds an object you `remove`, or the list you `insert` into | is asked again |
| shows an error of the returned type, or has a field of that type (`lastError: SyncError`) | is asked again |
| holds none of the returned objects | is left alone |

An error type is one without key fields whose name ends in `Error`. A mutation that returns one
(`stopSync: Sync | SyncError`) failed, so queries that could hold the error but show data are left alone.

Queries that are not on screen are not asked. If the mutation made their cached data old, they are
asked when they next mount.

### Ask for less

To spare a query its request, read the fields it shows from the mutation's result:
`const { status, text } = await mutation.toggleTodo({ id })`. Fields you write in
[`optimistic`](mutations.md#optimistic-updates) count too.

Two settings do this for you:

- [`stableUnder`](#a-querys-list-that-a-mutation-leaves-alone) on a list, when a change cannot
  move items in or out of it.
- `mutationResults: 'shared'` in the config. Every mutation then also selects what other queries
  read of the objects it returns. That saves requests, but a read added on one screen changes the
  documents and persisted ids of the mutations. [`tactiql diff`](costs.md#what-a-change-costs)
  names the read behind each change.

### Choose what is asked again

The `refetch` option of a call replaces the rules for that call:

```tsx
// src/TodoTools.tsx
import { startMutation } from './graphql';

export function TodoTools({ id }: { id: string }) {
  const mutation = startMutation();
  return (
    <p>
      {/* The result is all that changes: ask nothing. */}
      <button onClick={() => mutation.toggleTodo({ id }, { refetch: false })}>Toggle</button>
      {/* deleteTodo returns a Boolean, so name the type it changes. */}
      <button onClick={() => mutation.deleteTodo({ id }, { refetch: ['Todo'] })}>Delete</button>
    </p>
  );
}
```

- `refetch: false` asks nothing.
- `refetch: ['Todo']` asks the queries that can hold a `Todo`, and no others.

What you leave out keeps its old value on screen until the next mutation, `refetch()`, poll or
remount. `tactiql print` lists those fields under `not in the result`.

With the document cache, `refetch: false` can still cost a request later. urql drops its cached
results of the returned types, so a query that subscribes again asks once. Preact's bindings do
that after a re-render.

## A query's list that a mutation leaves alone

A list is asked again after a mutation because an item may have moved in, out or within it. If a
field cannot do that, name it in `stableUnder`:

```tsx
// src/AllTexts.tsx
import { startQuery } from './graphql';

export function AllTexts() {
  // A rename moves no todo into, out of or within this list.
  const query = startQuery({ stableUnder: ['text'] });
  return <ul>{query.todos({ limit: 20 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

A [definition](definitions.md#queries-outside-components) takes it as its second argument, and
[`startPages()`](pagination.md#pagination) in its options:

```tsx
// src/todosFrom.tsx
import { defineQuery, startQuery } from './graphql';

export const todosFrom = defineQuery((query, offset: number) => query.todos({ limit: 10, offset }), { stableUnder: ['text'] });

export function TodosFrom({ offset }: { offset: number }) {
  const todos = startQuery(todosFrom, offset);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

A mutation that changes only those fields of todos in the list now updates it with no request.
To make that possible, the mutation also selects the other fields the list shows. One that changes
any other field asks the list again.

- Write the names as a literal array in the call. A variable, a spread or a field the items do not
  have is TACTIQL1373.
- A field that the list takes as an argument is never stable. `todos(status:)` is asked again when
  a status changes.
- In development, the console warns when the list's next answer shows that the declaration was
  wrong.

## Keys

TactiQL matches objects by type and `id`. Every query selects `id` on each object that has one.

If a type is identified by another field, name it in the config:

```ts fragment
// tactiql.config.ts
export default defineConfig({
  schema: 'schema.graphql',
  keys: {
    Repository: ['nameWithOwner'],
    ReactionGroup: null, // no key: it belongs to the object that holds it
  },
});
```

A key must identify the object among **all** objects of its type, not only among its neighbours.
GitHub has one `ReactionGroup` per issue and emoji. With `['content']` as its key, a heart on an
issue would also show on every comment that has hearts. Use `null` for such a type.

`keyFields` changes the default for every type. `keyFields: ['id', 'slug']` selects whichever of
the two a type has. `keyFields: false` selects only what you read.

An object without a key cannot be found in a mutation's result. It is updated through the object
that holds it, and cannot be [read again by its key](definitions.md#the-same-object-again-by-its-key).

## Opting in to the normalized cache

Use Graphcache, urql's normalized cache, when many screens show the same objects and should open
from loaded data, or when your app works offline. It adds weight to the bundle, and keys and
`updates` to maintain. Start without it.

1. Install `@urql/exchange-graphcache`.
2. Set `graphcache: true` in the config. Installing the package alone changes nothing. A client
   that uses Graphcache without the setting gets a warning (TACTIQL1251).
3. Run `npx --no -- tactiql codegen`. It writes `graphql.cache.ts` next to the generated module,
   and your bundler plugin keeps it current.
4. Pass its options to the client:

```ts
// src/client.ts
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { fetchExchange } from 'urql';
import { connect } from './graphql';
import { graphcache } from './graphql.cache'; // { possibleTypes, keys }

const updates = {}; // your Graphcache updates
export const api = connect({ url: '/graphql', exchanges: [normalizedCache({ ...graphcache, updates }), fetchExchange] });
```

`normalizedCache()` takes the same options as Graphcache's `cacheExchange()`. Use it instead of that
one: on plain `cacheExchange()`, a TactiQL screen can stay in its loading state when Graphcache drops
a request. To move an existing client over, see [Coming from urql and
Graphcache](adopting.md#coming-from-urql-and-graphcache).

**Keep a failed query from clearing another screen.** A comments error can make the server
return a null todo even when the todo exists. Graphcache can then tell a title query that
the todo is missing. If the client rejects partial query data, import `rejectPartialQueries`
from `@tactiql/runtime/graphcache` and use
`exchanges: [normalizedCache({ ...graphcache }), rejectPartialQueries, fetchExchange]`.

This drops all data that comes with a GraphQL error on an ordinary query. The caller still
gets the error. A successful null still clears the todo. Leave the exchange out if you use
`partial: true` to show the successful fields. It leaves mutations, subscriptions, queries
with `@defer` and stripped documents alone. An earlier answer can remain in the cache,
so [replace the client when the account changes](signed-in.md).

**What is generated.** The file is for Graphcache 9: an older one can ignore `possibleTypes` (TACTIQL1250). `keys` come from
your config, and entries you write after the spread win. `updates`, `optimistic` and `resolvers`
stay yours to write.

**`graphcache: 'schema'`** also puts the schema in the file. Graphcache can then answer a query
with the part it has. That part shows only in queries with [`partial: true`](loading.md#partial-data).

**`tactiql check` notes types without a key.** Give each a key or `null` in `keys`. If they are
all embedded on purpose, set `embedKeyless: true`. Types with a field of type `ID` are still named.

**Do not put `relayPagination()` on a field that [`startPages()`](pagination.md#pagination) reads.**
It merges all pages into each answer.

## Details

### Results that are an interface or a union

A mutation can return a type such as `Todo | ValidationError`. Fields are selected only for the
types your code narrows to.

```graphql schema
# added to the Todos schema
extend type Mutation {
  retitleTodo(id: ID!, text: String!): RetitleResult!
  pin(id: ID!): Node
}

union RetitleResult = Todo | ValidationError

type ValidationError {
  message: String!
}
```

```tsx
// src/Retitle.tsx
import { useState } from 'react';
import { startMutation } from './graphql';

export function Retitle({ id }: { id: string }) {
  const mutation = startMutation();
  const [status, setStatus] = useState('');
  async function retitle(text: string) {
    const result = await mutation.retitleTodo({ id, text });
    // Narrowed to Todo: the result carries what a page holding the todo reads of it, and
    // the page is updated from it. `pin` returns a Node the code does not narrow: its id
    // only, and that page is asked again.
    setStatus(result.__typename === 'Todo' ? `Renamed to “${result.text}”` : result.message);
  }
  return (
    <p>
      <button onClick={() => void retitle('Renamed')}>Rename</button>{' '}
      <button onClick={() => void mutation.pin({ id })}>Pin</button> <output>{status}</output>
    </p>
  );
}
```

Narrowed to `Todo`, the result has `text`, and a page that shows it is updated. `pin` returns a
`Node` that the code does not narrow. Its result has the id only, so that page is asked again.

### When a mutation fails

A failed mutation without data refetches nothing. With the document cache, one that rejects with
partial data still refetches the queries that hold the types in that data.

### Coming back to a screen

When you leave a screen, TactiQL keeps what it showed. If you return and nothing on it needs
asking again, it shows at once with later changes applied and sends no request. A client keeps the
last 50 queries this way. This applies to the document cache in the browser.

### What Graphcache asks again

Graphcache writes the result into every query that holds the object. A query is asked again, once,
when it shows something the cache cannot write:

- a field the result lacks, or one with arguments
- a list of objects with keys, even when the result has it
- a link or list that is empty and may now hold the returned object

When a mutation returns an object that no query in the cache holds, such as a new order, Graphcache
itself asks the queries that show other orders. It does so whatever `refetch` says. An `updates`
function for that mutation prevents it.

### Other cases

**Older answers.** A request sent before a mutation cannot bring old values back over its result.
Once the mutation settles, no query on screen shows an older value of a returned object, unless
`refetch` told it not to ask.

**Hidden screens.** A query under a suspended boundary or `<Activity mode="hidden">` keeps what it
shows and is asked again when it is shown.

**Your own client.** If you create the urql client yourself, put `afterCacheExchange()` from
`@tactiql/runtime` right after `cacheExchange`. `connect({ url })` does this for you, and
`normalizedCache()` includes it.

**Partial results.** A query waits for its whole result, also when the cache has part of it. Use
`partial: true` to show the part.

**Finding out why.** [`requestLog`](debugging.md) names the mutation and the rule
behind every request, for example `list of Todo`.

---

Next: [Subscriptions](subscriptions.md) · [All guides](README.md)
