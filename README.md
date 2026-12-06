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
  id
  text
}
```

## Setup

```sh
npm install @nogql/runtime urql @urql/core graphql
npm install -D @nogql/cli @nogql/compiler @nogql/vite-plugin typescript
npx nogql init            # writes nogql.config.ts for your schema.graphql, generates src/graphql.ts
```

```ts
// nogql.config.ts
import { defineConfig } from '@nogql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  output: 'src/graphql.ts', // generated; must be included by your tsconfig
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
urql's `subscriptionExchange` in the client. For Preact, set
`runtime: '@nogql/runtime/preact'`; it is built on `@urql/preact` and exports the same
functions.

Requires `typescript` 7.1 or newer, or `tsrs`; set `backend` in the config to pick one.

| Config | Default | |
| --- | --- | --- |
| `schema` | | GraphQL SDL file(s) |
| `output` | `src/graphql.ts` | The generated module you import `startQuery` and types from |
| `tsconfig` | `tsconfig.json` | |
| `backend` | `typescript`, else `tsrs` | Type checker to run on |
| `runtime` | `@nogql/runtime/react` | |
| `scalars` | `{}` | TypeScript types for custom scalars |
| `persisted` | off | `true` or `{ manifest, stripDocuments }`, see below |
| `fragmentArguments` | `inline` | `native` also prints the fragment arguments RFC syntax, see below |
| `keyFields` | `['id']` | Selected on every object that has them; `false` to select only what you read |

## The rules

`nogql codegen` (run by `init`, the Vite plugin and the CLI) turns your schema into a
TypeScript module: object types become interfaces, abstract types become unions of
their concrete types, fields with arguments become methods, and `startQuery()`
returns the `Query` type. The compiler then follows every read:

1. **Read schema data from `startQuery()`, a mutation or subscription result, or a
   parameter of the function you are in.** However far a value travels (variables,
   destructuring, array methods, callbacks), each property you read adds a field.
2. **A function parameter typed with a schema type is a fragment**, named
   `Module_function_parameter`. Passing data to that function, as a call or JSX,
   spreads the fragment where the data came from. Queries are linked across modules.
3. **Fields with arguments are methods with an object literal**: `todo.comments({ first: 2 })`.
   Literals are inlined; anything else becomes a variable whose expression moves into
   the `startQuery()` call, so it must be computable when the query starts. An argument
   written under a guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`, or after an
   early `return`) is computed under the same guard there.
4. **Conditional reads** behind `if`, `&&`, `||` or `?:` get `@include` when the guard
   can be decided as the query starts, and are fetched regardless when it cannot.
5. **Narrowing by `__typename`** becomes `... on Type`; the checker says which types
   are still possible at each read.
6. **Data is the plain JSON response.** `startQuery()` receives its operation
   (document and SHA-256 id) and `x.todos({ limit })` becomes a read of the aliased
   response key. Keep local state next to the data (`{ ...todo, editing: true }`).

If the compiler cannot tell which query a read belongs to, that is a compile error,
never a field that is missing at runtime. Every error is listed
[below](#what-is-an-error-and-how-to-fix-it) with its fix.

In development, the runtime also wraps the data it hands out: reading a field that
is not in the response throws (naming the operation, the field and the path) instead
of returning `undefined`. That catches what static analysis cannot see, such as a
cast through `any` or code outside the TypeScript project. It is off when
`NODE_ENV` is `production`, so bundlers remove it; `setRuntimeGuard(false)` from
`@nogql/runtime` turns it off. The wrapped data cannot be copied by the structured
clone algorithm (`structuredClone`, `postMessage`, IndexedDB): pass
`unguarded(todo)` from `@nogql/runtime` to those, which is the data itself.

## Queries

`startQuery()` runs while rendering, follows the rules of hooks and suspends until the
data is there. Everything the component and the components it passes data to read is
one request:

```tsx
export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });            // $limit, computed from the prop
  return todos.map((todo) => (
    <li key={todo.id}>
      <TodoItem todo={todo} />                    {/* spreads TodoItem's fragment */}
      {showComments && todo.comments({ first: 2 }).map((c) => c.body)}  {/* @include */}
    </li>
  ));
}
```

To run a compiled operation outside a component (preloading, scripts), pass its
artifact to `fetchQuery(client, artifact, variables)` from `@nogql/runtime`.

## Data flows the compiler follows

Schema data can move through your code; the compiler follows it back to the query that fetches it:

- **Reassignments and destructuring:** `let todo = a; todo = b` selects on both. A variable that changes after the query starts can't be used as a query argument.
- **Computed keys:** `todo[key]` works when `key` is typed as a field name or a union of field names (`'text' | 'done'`).
- **Copies, rest elements and structural types:** `{ ...todo }`, `const { text, ...rest } = todo`, or a prop typed `{ name: string }` select the fields that are read or that the type names.
- **Return values:** `authorOf(todo).name` selects `author { name }` on the data you passed in. A function returning an object (`const { todos } = useData(props)`) works per property.
- **Custom hooks with their own query:**

  ```ts
  export function useTodos(limit: number) {
    return startQuery().todos({ limit });
  }
  // elsewhere
  const todos = useTodos(10);
  todos.filter((todo) => todo.done);
  ```

  Each direct call of `useTodos` gets a fragment (`TodoCount_useTodos`) that `useTodos`' query spreads, so the fields callers read are fetched by the hook. Call hooks by name: a hook stored in a variable and called later can't be tracked. Field arguments inside such reads must be constants; move dynamic ones into the hook.
- **Render props and callbacks:** `<List items={todos} renderItem={(todo) => <Row todo={todo} />} />` works when `List` is generic in the item type (`<T>(props: { items: T[]; renderItem: (item: T) => ... })`) or comes from a library. A non-generic callee could call the function with any data, so that is an error (NOGQL1018). The same goes for higher-order components: render the component where the data is passed to it.
- **Data handed to code out of sight** (a declared function without a body, a component held in a variable) is checked against the type it declares: a loosely typed place (`unknown`, a type parameter) selects nothing, a structural type selects the fields it names, and a schema type is an error (NOGQL1007), since whatever that code reads would not be fetched.

### State, refs, context and stores

Values that live across renders (`useState`, `useRef`, `useContext`, store hooks) are not traced: they may hold data of a query that has changed since. Keep the id instead and look the object up in the current data:

```ts
const [selectedId, setSelectedId] = useState<string>();
const selected = todos.find((todo) => todo.id === selectedId);
```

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

### The cache

Every operation selects `id` (the `keyFields` config) on each object that has one, so
a normalized cache such as Graphcache can identify objects and a mutation's result
updates them. Each compiled operation also lists every object type its response can
contain; the runtime passes them to urql as `additionalTypenames`. With urql's default
document cache this means a query refetches after a mutation returns one of its types,
even when the query's list came back empty and so had no `Todo` in it to go by.

## Fragment arguments

Props of a component that aren't schema data can drive its fragment. A prop used in a
field's arguments, or as a condition, becomes a fragment argument that whoever renders
the component supplies:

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

- **Values** (`first: comments`) take a literal default from the destructuring. The
  caller passes a literal, something the query can compute when it starts, or one of
  its own props (which then becomes its own fragment argument). Anything else, like a
  value read from the query data, is a compile error at the place it is passed.
- **Conditions** (`if`, `&&`, `||`, `?:`) on a prop become `@include`. If the condition
  can't be decided when the query starts (`showAuthor={todo.done}`, a spread
  `{...rest}` after the prop, a prop the component reassigns), the field is fetched
  regardless.

By default the compiler compiles fragment arguments away: each fragment is specialized
per distinct set of argument values (`TodoItem_todo_1a2b3c4d`), so documents are plain
GraphQL any server accepts, and response keys don't depend on who renders the
component. Set `fragmentArguments: 'native'` to also produce the
[fragment arguments](https://github.com/graphql/graphql-spec/pull/1081) syntax
(`...TodoItem_todo(showAuthor: $detailed, comments: 5)`) for servers that support it
(such as graphql-js 17 with `experimentalFragmentArguments`). That document goes into
the persisted manifest and sets the operation id; the client still sends the inline
one, because urql's parser does not accept spread arguments yet.

## Persisted operations

Every operation has a stable id (SHA-256 of its document), sent to urql as
`documentId`. The same reads always produce the same document and id. With
`persisted` set, builds and `nogql persist` write the `{ id: document }` manifest for
your server. `persisted: { stripDocuments: true }` removes the query text from
production bundles, so clients send ids only, for queries, mutations and
subscriptions alike (urql sends a `documentId` and no `query`). urql's development
build checks the type of each operation against its document, which a stripped
document does not have, so strip documents in production builds only; the Vite plugin
keeps them in dev. To send ids while keeping documents for a normalized cache, use
`@urql/exchange-persisted` with `generateHash: persistedHash`.

## The CLI

```
nogql init [--agents]            config + codegen; --agents writes the agent guide into AGENTS.md
nogql codegen                    generate the schema module
nogql check [files...]           analyze the project, or the given modules and what their queries spread
nogql print [files|names...]     the documents: variables, their source expressions, included fragments
nogql why <file>:<line>:<col>    where a read ends up, or which hop could not be followed
nogql persist [file]             write the persisted operations manifest
nogql explain [code]             explain a diagnostic and how to fix it
nogql agents                     print the guide for coding agents
```

Every command has `--help` with an example. Diagnostics print with a code frame and
the fix:

```
src/errors.ts:7:10 - error NOGQL1001: Cannot tell where "todo" comes from. ...
  |
7 |   return todo.text;
  |          ^^^^
help: Receive the data as a parameter instead of loading it some other way:
        - function Title() {
        ...
```

With `--json`, a command prints exactly one JSON object on stdout and logs on stderr.
The exit code is 0 without errors, 1 with errors, 2 for a usage or config problem.

```json
{ "version": 1, "ok": false,
  "diagnostics": [{ "code": "NOGQL1002", "severity": "error", "title": "Field with arguments read without calling it",
    "message": "...", "help": "...", "file": "src/App.tsx",
    "range": { "start": { "line": 7, "column": 10, "offset": 123 }, "end": { "line": 7, "column": 23, "offset": 136 } },
    "related": [],
    "fix": { "description": "Call comments() without arguments",
             "edits": [{ "file": "src/App.tsx", "range": { ... }, "text": "()" }] } }],
  "operations": [{ "name": "TodoListQuery", "kind": "query", "id": "dee4...", "file": "src/TodoList.tsx" }] }
```

`related` points at a second place involved (the first of two conflicting spreads, the
component that needs an argument); `fix` is present only when the fix is certain.
`print --json` adds `document`, `variables: [{ name, type, expression }]` and
`fragments: [{ name, file }]` to each operation; `why --json` returns the `read`, its
`landings` (fragment or operation, type, response key and path) and every operation
that includes it with the fragments `via` which it does.

```
$ nogql why src/TodoItem.tsx:5:58
src/TodoItem.tsx:5:58: user.name
  selects User.name in fragment TodoItem_Avatar_user (src/TodoItem.tsx) at name
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo → TodoItem_Avatar_user: data.todoAdded.author.name
  in query TodoListQuery via TodoItem_todo → TodoItem_Avatar_user: data.todos_10fafee0.author.name
```

## Working with coding agents

nogql is built to be driven by an agent that edits code, runs a command and fixes
what it says. `nogql init --agents` writes a guide into `AGENTS.md` (between markers,
replaced on the next run), and `nogql agents` prints it, to pipe into `CLAUDE.md` or
wherever your agent reads instructions. It holds the mental model, the rules, the
workflow and a recipe per diagnostic generated from the same registry as
`nogql explain`, so it cannot drift. The loop it teaches:

1. Edit, then `nogql check <changed files> --json`.
2. Apply `fix.edits` where present; otherwise follow `help`. Repeat until exit code 0.
3. `nogql print <file> --json` to verify what a component fetches;
   `nogql why <file>:<line>:<col> --json` when a read does not end up where expected.
4. In tests and dev, a thrown `nogql: "x" was read from the data of ...` is a read the
   compiler did not see: type the value instead of casting it.

## What is an error, and how to fix it

Each of these would otherwise be a field that is silently missing, or a document the
server rejects. `nogql explain <code>` prints the reasoning and before/after recipes.

| Code | Error | Fix |
| --- | --- | --- |
| NOGQL1001 | Read cannot be traced to a query | Take the data as a parameter, or read it from `startQuery()` |
| NOGQL1002 | Field with arguments read without calling it | Call it: `todo.comments({ first: 2 })`, or `todo.comments()` when no argument is required |
| NOGQL1003 | Arguments are not an object literal | Write `query.todos({ limit: 10 })`, not `query.todos(args)` |
| NOGQL1004 | Argument is not known when the query starts | Compute it from props or state before `startQuery()`, or start a second query in a child |
| NOGQL1005 | Value in a fragment is not a fragment argument | Take it as a prop, with a literal default if any |
| NOGQL1006 | Fragment function has no name | Name the function (reserved: today an anonymous function's reads are NOGQL1001) |
| NOGQL1007 | Cannot see what is passed to a fragment prop, or what reads it | Pass an object literal at the call; hand code out of sight only the values it needs |
| NOGQL1008 | No GraphQL type for a parameter | Type it with a schema union or interface, or split it |
| NOGQL1009 | Argument is not known when the mutation or subscription is sent | Use values from before the call; read result-dependent data in a follow-up query |
| NOGQL1010 | Mutation or subscription field is not called directly | Call `mutation.addTodo(...)` where it is used; wrap it in a function to pass it around |
| NOGQL1011 | Required fragment argument is not passed | Pass the prop, or give it a literal default |
| NOGQL1012 | Fragment argument value is not known when the query starts | Pass a literal or a prop, after any `{...spread}` |
| NOGQL1013 | Computed key on schema data does not name a field | Type the key as the field names it can be (`'text' \| 'done'`), or read the field by name |
| NOGQL1014 | Two field reads get the same response key | Read one of them from its own query, in a child component |
| NOGQL1015 | Query argument is guarded by something not known when the query starts | Guard it with values known before `startQuery()`, or pass the value to a child that starts its own query |
| NOGQL1016 | Field with arguments read as a plain property through a structural type | Call the field where the data is and pass the result |
| NOGQL1017 | Structural type nests deeper than the compiler follows | Take the schema type itself, or use a type that stops nesting |
| NOGQL1018 | Callback or component passed by reference could get data from anywhere | Make the callee generic in the data (`<T>`), or render the component where the data is |
| NOGQL1030 | Mutation or subscription field is picked by a key the compiler cannot read | Name the field: `mutation.archiveTodo(...)` |
| NOGQL1031 | Subscription reducer cannot be followed | Pass one reducer function, inline or by name |
| NOGQL1032 | Spread arguments in a mutation or subscription call | Pass the arguments object and options explicitly |
| NOGQL1033 | Two rewrites of the same code overlap | Split the expression so each call stands on its own, and report it |
| NOGQL1040 | Component passes too many props on for the query to follow | Compute the value where the query starts and pass it straight down |
| NOGQL2001 | Two operations or fragments have the same name | Rename a function or file |
| NOGQL2002 | Fragment spreads itself | Start a query per level, passing the id down |
| NOGQL2003 | The generated document is not valid GraphQL | A compiler bug: `nogql print` the operation and report it |
| NOGQL2004 | Spread fragment was not found | Include the module in `tsconfig.json` |
| NOGQL2005 | Same fragment spread with different arguments | Pass the same values, or move one to its own query |

## Not built yet

- **Pagination**: no connection helpers or `fetchMore`; page by changing arguments.
- **Refetching** a query on demand (beyond what urql's cache invalidation does).
- **Optimistic updates** for mutations.
- **Hooks called through a variable**: data a custom hook returns from its own query
  only reaches call sites that name the hook (see [Data flows](#data-flows-the-compiler-follows)).

## Packages

| Package | |
| --- | --- |
| `@nogql/compiler` | Schema codegen, analysis, linking and code transform |
| `@nogql/cli` | `nogql init`, `codegen`, `check`, `print`, `why`, `persist`, `explain`, `agents` |
| `@nogql/vite-plugin` | Compiles modules in dev (with HMR across fragments) and build |
| `@nogql/runtime` | Runs compiled operations on urql: `@nogql/runtime/react` for React, `@nogql/runtime/preact` for Preact |

## Development

```sh
pnpm install
pnpm test                               # builds, then runs compiler, CLI, runtime and end-to-end tests
pnpm --filter nogql-example-todos dev   # example app
```
