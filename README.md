# nogql

A GraphQL client that doesn't feel like GraphQL. You read data like plain objects; a
compiler built on the TypeScript 7 type checker (`typescript` or `tsrs`) follows what
you read and writes the queries.

```tsx
import { startQuery } from './graphql';

export function TodoList({ limit }: { limit: number }) {
  const query = startQuery();
  const todos = query.todos({ limit });

  return todos.map((todo) => <TodoItem key={todo.id} todo={todo} />);
}
```

```tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
```

compiles to one document, composed upwards from the components that use the data:

```graphql
query TodoListQuery($limit: Int) {
  todos_10fafee0: todos(limit: $limit) {
    __typename
    id
    ...TodoItem_todo
  }
}

fragment TodoItem_todo on Todo {
  __typename
  text
}
```

## How it works

`nogql codegen` turns your schema into a TypeScript module: object types become
interfaces, abstract types become unions of their concrete types, fields with
arguments become methods, and `startQuery()` returns the `Query` type.

The compiler then analyzes each module on its own:

- **Queries.** Every `startQuery()` call is an operation. Each property read on its
  result, however far the value travels through variables, destructuring, array
  methods and callbacks, adds a field.
- **Fragments.** Every function parameter typed with a schema type is a fragment,
  named `Module_function_parameter`. Passing data to that function (a call or JSX)
  spreads the fragment where the data came from. Queries are linked across modules.
- **Arguments.** Literal arguments are inlined. Anything else becomes a variable,
  and its expression moves into the `startQuery()` call, so it must be computable
  when the query starts.
- **Mutations and subscriptions.** Every `mutation.field(...)` or
  `subscription.field(...)` call is its own operation with that one root field; reads
  on its result select the fields below it. See below.
- **Abstract types.** Narrowing by `__typename` becomes `... on Type`; the compiler
  asks the checker which types are still possible at each read.
- **Conditionals.** A read behind `if`, `&&`, `||` or `?:` gets `@include` when the
  guard can be decided as the query starts.
- **Output.** `startQuery()` receives its operation (document plus SHA-256 id), and
  `x.todos({ limit })` becomes a read of the aliased response key. Data at runtime
  is the plain JSON response.

If the compiler cannot tell which query a read belongs to, it is a compile error
rather than a field that is missing at runtime.

## Mutations and subscriptions

```tsx
import { startMutation, startSubscription } from './graphql';

function AddTodo() {
  const mutation = startMutation(); // while rendering; returns a stable executor

  async function onSubmit(text: string) {
    const todo = await mutation.addTodo({ text: text.trim() });
    console.log(todo.id, todo.text); // reads after the await select fields
  }
  // ...
}

function Feed({ listId }: { listId: string }) {
  const subscription = startSubscription();
  // The latest event, `undefined` until the first one arrives.
  const latest = subscription.todoAdded({ listId });
  // Or fold events into a value; reads inside the reducer select fields too.
  const texts = subscription.todoAdded({ listId }, (all: string[] = [], todo) => [...all, todo.text]);
  // Options always come last.
  const paused = subscription.todoAdded({ listId }, { pause: !listId });
  // ...
}
```

compiles the first call to

```graphql
mutation AddTodo_onSubmit_addTodoMutation($text: String!) {
  addTodo(text: $text) {
    __typename
    id
    text
  }
}
```

- The generated module has `startMutation()` / `startSubscription()` when the schema
  has those root types. They return `$Mutation` / `$Subscription` executors, and any
  call of a field on a value of that type compiles, so an executor can be passed
  around as a prop. Call fields directly: `const add = mutation.addTodo` is an error.
- Argument values are evaluated where they are written, once, when the call runs,
  so anything goes (`text.trim()`); literals are inlined as usual. An arguments
  object the compiler cannot see into (`mutation.addTodo(input)`) is sent as the
  variables as it is.
- Fields with arguments read from the result (`todo.comments({ first })`) are part of
  the same request, so their values must be known when the call is made: values
  declared before it, without function calls. A value that comes from the result
  itself needs a follow-up query.
- Passing the result, an event or a reducer's value into a component spreads its
  fragment, like query data. `@include` is not used: these operations start when they
  are called.
- Mutations resolve to the root field and reject with urql's `CombinedError`.
  Subscriptions follow the rules of hooks, return `undefined` until an event for the
  current variables arrives (never one from earlier variables), and throw errors
  while rendering, for an error boundary.

## Fragment arguments

Props of a component that aren't schema data can drive its fragment. A prop used in a
field's arguments, or as a condition, becomes a fragment argument that whoever renders the
component supplies:

```tsx
export function TodoItem({ todo, showAuthor, comments = 3 }: { todo: Todo; showAuthor?: boolean; comments?: number }) {
  return (
    <li>
      {todo.text}
      {showAuthor && todo.author?.name}
      {todo.comments({ first: comments }).length}
    </li>
  );
}

// in the component that calls startQuery()
<TodoItem todo={todo} showAuthor={props.detailed} comments={5} />
```

- **Values** (`first: comments`) take a literal default from the destructuring. The caller
  passes a literal, something the query can compute when it starts, or one of its own props
  (which then becomes its own fragment argument). Anything else, like a value read from the
  query data, is a compile error at the place it is passed.
- **Conditions** (`if`, `&&`, `||`, `?:`) on a prop become `@include`. If the condition
  can't be decided when the query starts (`showAuthor={todo.done}`, a spread
  `{...rest}` after the prop, a prop the component reassigns), the field is fetched
  regardless.

By default the compiler compiles fragment arguments away: each fragment is specialized per
distinct set of argument values (`TodoItem_todo_1a2b3c4d`), so documents are plain GraphQL
any server accepts, and response keys don't depend on who renders the component. Set
`fragmentArguments: 'native'` to also produce the
[fragment arguments](https://github.com/graphql/graphql-spec/pull/1081) syntax
(`...TodoItem_todo(showAuthor: $detailed, comments: 5)`) for servers that support it (such as
graphql-js 17 with `experimentalFragmentArguments`). That document goes into the persisted
manifest and sets the operation id; the client still sends the inline one, because urql's
parser does not accept spread arguments yet.

## Packages

| Package | |
| --- | --- |
| `@nogql/compiler` | Schema codegen, analysis, linking and code transform |
| `@nogql/cli` | `nogql codegen`, `check`, `print`, `persist` |
| `@nogql/vite-plugin` | Compiles modules in dev (with HMR across fragments) and build |
| `@nogql/runtime` | Runs compiled operations on urql: `@nogql/runtime/react` for React, `@nogql/runtime/preact` for Preact |

## Setup

```ts
// nogql.config.ts
import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // must be included by your tsconfig
  persisted: true,
});
```

```ts
// vite.config.ts
import nogql from '@nogql/vite-plugin';

export default defineConfig({ plugins: [nogql(), react()] });
```

Wrap the app in urql's `Provider` (re-exported from `@nogql/runtime/react`) and render
components that call `startQuery()` under a `Suspense` boundary. Subscriptions need
urql's `subscriptionExchange` in the client.

For Preact, set `runtime: '@nogql/runtime/preact'` in the config; it is built on
`@urql/preact` and exports the same functions.

Requires `typescript` 7.1 or newer, or `tsrs`; set `backend` in the config to pick one.

## Persisted operations

Every operation has a stable id, sent to urql as `documentId`. With `persisted` set,
builds and `nogql persist` write the `{ id: document }` manifest for your server.
`persisted: { stripDocuments: true }` removes the query text from production bundles,
so clients send ids only, for queries, mutations and subscriptions alike (urql sends
a `documentId` and no `query`). urql's development build checks the type of each
operation against its document, which a stripped document does not have, so strip
documents in production builds only; the Vite plugin keeps them in dev. To send ids
while keeping documents for a normalized cache, use `@urql/exchange-persisted` with
`generateHash: persistedHash`.

## Not there yet

- Data returned from a function to its caller, such as a custom hook that returns
  query data, and render props. Both are reported as compile errors today.

## Development

```sh
pnpm install
pnpm test                               # builds, then runs compiler and end-to-end tests
pnpm --filter nogql-example-todos dev   # example app
```
