# Costs and data flow

See what an edit does to your requests before you merge it, what TactiQL adds to your bundle, and
how far the compiler follows your data.

- [What a change costs](#what-a-change-costs): the operations snapshot and `tactiql diff`
- [What the runtime weighs](#what-the-runtime-weighs)
- [Data flows the compiler follows](#data-flows-the-compiler-follows)
- [Assumptions](#assumptions) the compiler makes about your code
- [Guards the query keeps, and those it cannot](#guards-the-query-keeps-and-those-it-cannot): when a
  condition saves a fetch

## What a change costs

One new read can fetch a field for every item of a list, and the component's diff does not show it.
Two things do:

- The **operations snapshot**, `tactiql.operations.graphql`, lists every request your app sends,
  field by field. You commit it, so the pull request's own diff shows the change.
- **`tactiql diff`** says the same in words, the most expensive change first.

Suppose a details panel gets its todo from `todos.find(...)` and starts reading the todo's comments.
That is one line in the component. In the snapshot it is this:

```diff
-# ListQuery · query · src/List.tsx › List · id 7a918b8689e8
+# ListQuery · query · src/List.tsx › List · id cf6411874d27
 query ListQuery {
   #@ read at src/List.tsx › List
   todos(limit: 50) {  # list · up to 50
+    #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+    comments(first: 5) {  # list · up to 5 · per item of todos(limit: 50) · at most 250
+      #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+      body  # per item of todos(limit: 50) › comments(first: 5) · at most 250
+      #@ read at src/Details.tsx › Details · from src/List.tsx › List `todos.find((todo) => todo.id === selected)`
+      id  # per item of todos(limit: 50) › comments(first: 5) · at most 250 · key
+    }
     #@ read at src/List.tsx › List
     id  # per item of todos(limit: 50) · key
```

`tactiql diff` explains it:

```
$ tactiql diff
tactiql diff against origin/main (merge base 012345678): 1 operation changed.

ListQuery   src/List.tsx:9
  + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250
      read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`
      why every item: the object comes out of the list, so each item may be the one. When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  persisted id  7a918b8689e8 → cf6411874d27
```

The panel's comments are fetched for all 50 todos, because the object comes out of the list. To
fetch them for one todo, pass the panel the id and let it start its own query:

```tsx
// src/TodoPanel.tsx
import { startQuery } from './graphql';
export function TodoPanel({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <p>{todo.text}: {todo.comments({ first: 5 }).map((comment) => comment.body).join(', ')}</p>;
}

// src/TodoChooser.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
import { TodoPanel } from './TodoPanel';
export function TodoChooser() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 50 });
  const pick = todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>);
  return <div>{pick}{selectedId && <TodoPanel id={selectedId} />}</div>;
}
```

```graphql
query TodoPanelQuery($id: ID!) { todo_ddac779b: todo(id: $id) { comments_6b375b7f: comments(first: 5) { body id } id text } }
query TodoChooserQuery { todos_7c969688: todos(limit: 50) { id text } }
```

### Read the numbers

Each list in the snapshot says how many items it can have. From the todos example's snapshot:

```text
search(text: $text) {  # list · unbounded
todos(limit: $limit) {  # list · up to $limit
comments(first: 2) @include(if: $showComments) {  # list · up to 2 · per item of todos(limit: $limit)
```

| Text | Meaning |
| --- | --- |
| `up to 50` | The `first`, `last`, `limit` or `take` argument asks for 50 |
| `up to $limit` | A variable sets the limit |
| `unbounded` | No limit argument: the server decides. Look at this line in a review |
| `at most 250` | The product of nested lists: the most objects the field is fetched for |

These are upper bounds taken from the argument names. They are never counts.

Raising a limit is a change of cost too. `tactiql diff` shows it as
`~ todos(limit: 50) → todos(limit: 500) up to 50 → 500 · at most 250 → 2500`.

### Keep the snapshot current

1. Run `npx --no -- tactiql codegen --snapshot` once and commit the file.
2. While you work, the dev server or a watch build keeps it up to date once your saves settle.
   `next dev` does so with webpack. Otherwise run `npx --no -- tactiql codegen`.
3. In CI, `tactiql check` fails when the file is stale (TACTIQL1340).

Never edit it by hand. After a merge conflict, run `tactiql codegen`: it does not read the old file.

The `snapshot` option in the config sets how strict this is: `true` makes a missing file an error
(TACTIQL1341), a path puts the file elsewhere, and `false` turns it off.

### `tactiql diff`

It compiles your working tree and compares it with the snapshot at the point where your branch left
`origin/HEAD`. It needs no checkout or install of the base.

| Option | Effect |
| --- | --- |
| `--base <ref>` | Compare with another ref |
| `[files...]` | Report only what an edit of these files costs |
| `--fail-on <kinds>` | Exit with code 1 when the diff has one of these [kinds](#kinds-of-change) |
| `--markdown` | One line per operation, with the details folded |
| `--json` | The changes as data ([shape](#the-json-of-tactiql-diff)) |

When the base has no snapshot, it says how to get one and exits with code 0.

### In every pull request

This GitHub Actions job writes the diff to the job's summary and to one comment on the pull request,
which it updates on each push. A pull request from a fork gets the summary only, because its token
can't comment.

```yaml
# .github/workflows/tactiql-diff.yml
name: tactiql diff
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the base branch's history, for the merge base
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - name: tactiql diff
        run: |
          npx --no -- tactiql diff --base "origin/$GITHUB_BASE_REF" --markdown > tactiql-diff.md
          cat tactiql-diff.md >> "$GITHUB_STEP_SUMMARY"
          { echo '<!-- tactiql-diff -->'; cat tactiql-diff.md; } > comment.md
          id=$(gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" --paginate \
            --jq '.[] | select(.body | startswith("<!-- tactiql-diff -->")) | .id' | head -n 1)
          if [ -n "$id" ]; then
            gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -F body=@comment.md > /dev/null
          else
            gh pr comment "$PR" --body-file comment.md
          fi
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
```

In a monorepo, run it in the package that has the config (`working-directory:`). Add
`--fail-on new-operation,list-field` to fail the check on those changes.

### Kinds of change

`--fail-on` and `--json` use these names. The most expensive come first.

| Kind | What changed |
| --- | --- |
| `new-operation` | A new request |
| `list-field` | A field is fetched for each item of a list |
| `asked` | How often a `startQuery(todo)` is asked, such as once per item instead of once |
| `unconditional` | A field lost its `@include` |
| `first-part` | A field that came later, in a `<Later>` part, now comes with the first part |
| `refetch` | A mutation now causes a query to be asked again |
| `patch` | A call now writes a field beside its result |
| `field` | A new field outside a list |
| `arguments` | An argument changed, with the list's old and new limit: `up to 50 → 500` |
| `shared` | A read elsewhere puts a field in a mutation's response |
| `conditional` | A field got an `@include` |
| `later` | A field now arrives later, in a `<Later>` part |
| `retry` | What the retry of a `<Later>` part asks |
| `patched` | A mutation's result now updates a query without a request |
| `left-alone` | A call's `refetch: false` or `refetch: ['User']` now leaves a query alone ([Lists](mutations.md#lists-remove-and-insert)) |
| `unpatch` | A call no longer writes a field |
| `deprecated` | The schema now deprecates a field the app fetches |
| `removed-field`, `removed-operation` | A field or request is gone |

A mutation can change without an edit to its call: when a list with `stableUnder` shows a field that
it changes, or with `mutationResults: 'shared'` in the config ([the cache](cache.md)). The diff
names the read that did it.

### Snapshot details

**Places.** The file names a module and its functions, such as `src/TodoItem.tsx › TodoItem`, and no
line numbers. Adding a line above a read changes nothing in it. `tactiql diff`, `tactiql why` and
`tactiql print --fields` give the lines.

**Notes after a field.** `key`, `for the cache` or `for other queries` says why a field is there
that no code reads. `deprecated` and `later, in part <label>` mark the fields they name.

**Guards.** A comment such as `fetched whatever "open" says` marks a condition
[the query can't keep](#guards-the-query-keeps-and-those-it-cannot).

**Mutations.** Each ends with what every query does after it.

**Left out.** `__typename`, aliases, and operations that only tests start. The id shown is the first
12 characters of the [persisted id](persisted.md).

**esbuild.** With `--watch` or `serve`, the file is written after the first save, and not at the
start.

#### The JSON of `tactiql diff`

```text
{ base: { ref, commit, mergeBase },
  operations: [{ name, kind, at, status, renamed?: { from, because?, parts?, through? }, id?: { before, after },
    changes: [{ kind, field?, path?, limit?, perItemOf?, atMost?, lists?, cost?, provenance?, everyItem?,
      because?, before?, after?, query?, deprecated? }] }],
  counts }
```

`status` is `added`, `removed`, `changed` or `renamed`. An operation is `renamed` when a new file
with the same name makes its module's name longer. `parts` lists `<Later>` parts renamed with it.
`through` lists the files of renamed fragments that changed the id of an operation that kept its
name.

## What the runtime weighs

What each feature adds to the JavaScript you ship, in KB after gzip. Each row is a production Vite
build of a small app, compared with the app under "On top of", without React or Preact.

| Feature | What turns it on | KB gzip | On top of |
| --- | --- | --- | --- |
| urql alone | `@urql/core` and `urql`, without TactiQL | 11.0 | – |
| Queries | `startQuery()` | 17.7 | urql alone |
| Queries on connect() | `connect({ url })` and its client in the `Provider`, as [Setup](setup.md) writes it | 5.4 | Queries |
| Mutations and events | `startMutation()`, `startSubscription()`, `api.accept()` | 17.4 | Queries |
| Optimistic updates | `optimistic` or `patch` in a call | 2.4 | Mutations and events |
| Lists | `insert` or `remove` in a call | 8.2 | Mutations and events |
| Parts that come later | `<Later>` (`@defer`) | 4.2 | Queries |
| Feeds | `startPages()`, `definePages()` | 10.7 | Queries |
| Normalized cache | `normalizedCache()` of `@tactiql/runtime/graphcache`, Graphcache included | 27.0 | Queries |
| Server rendering | `<Hydrate>` | 6.1 | Queries on connect() |
| Queries in Preact | `runtime: '@tactiql/runtime/preact'` | 16.8 | urql alone |
| Live queries, no view library | `api.live()` with `signals: true` | 21.7 | urql alone |

You pay for a feature only when you use it, in the chunk of the screen that uses it. The compiler
adds the import. The normalized cache is the one you turn on yourself.

The setup in this guide, `connect({ url })`, is "Queries" plus "Queries on connect()". "Live
queries" includes `connect()`.

### The normalized cache in your client

`connect({ url })` uses urql's document cache. For
[Graphcache](cache.md#opting-in-to-the-normalized-cache), put `normalizedCache()` among the client's
exchanges, with the same options as Graphcache's `cacheExchange()`:

```ts
// src/client.ts
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { fetchExchange } from 'urql';
import { connect } from './graphql';
import { graphcache } from './graphql.cache';

const updates = {}; // your Graphcache updates
export const api = connect({ url: '/graphql', exchanges: [normalizedCache({ ...graphcache, updates }), fetchExchange] });
```

- It takes the place of Graphcache's own `cacheExchange()`. With that one, a client made by
  `connect()` throws at the first query and names the line to change.
- For offline support, give it the exchange:
  `normalizedCache(offlineExchange({ ...graphcache, storage }))`.
- It includes the mutations feature, because TactiQL then follows every mutation, urql's
  `useMutation` included.
- `@urql/exchange-graphcache` is an optional peer dependency. An app on the document cache ships
  none of it.
- In tests, pass it to the fixture client:
  `mockClient(fixture, { exchanges: [normalizedCache({ ...graphcache })] })`.

**A cache of your own.** A client you build yourself needs `afterCacheExchange()` right after its
document cache or your own cache. In `connect({ exchanges })`, your own cache holds results for the
client's [directive values](definitions.md#operation-directives) only. A query sent with other
values fails with an error that names the fix.

**Code that is not compiled.** A test that builds operations by hand installs what it uses, such as
`import { installFeeds } from '@tactiql/runtime/feeds'; installFeeds();`. The error for a missing
feature names the import. `@tactiql/runtime/testing` installs every feature.

## Data flows the compiler follows

You can move schema data through ordinary TypeScript, and each read still finds its query. Where the
compiler can't follow, it reports an error with a fix. [Supported patterns](patterns.md) is the
short list to rely on. This section answers "does it follow this?".

### Values

| Code | What is fetched |
| --- | --- |
| `let todo = a; todo = b` | The reads of `todo`, on both `a` and `b` |
| `{ ...todo }`, `const { text, ...rest } = todo` | The fields that are read of the copy |
| A prop typed `{ name: string }` or `Pick<Todo, 'text'>` | The fields the type names |
| `node.__typename === 'User'`, a type predicate, an assertion function | Reads after it, as `... on User` |
| `todo[key]` with `key: 'text' \| 'done'` | Each field the key can name |
| `Object.entries`, `Object.values`, `structuredClone`, `Map`, `Set`, `Object.groupBy`, `Array.from` | What you read of the result |
| `todos.map((todo) => ({ todo }))`, `flatMap`, `reduce` into a list or an object | What you read of the items |

Limits:

- A key typed `keyof Todo` fetches every field it can name, lists and objects included (warning
  TACTIQL1343). Type it as the fields you read.
- A field with arguments can't be read through a `Pick`, a structural type or a key helper. Read it
  where the data is and pass the value on.
- Narrowing data to a type it can't be is an error (TACTIQL1085).
- A copy that mixes two objects, `{ ...first, author: second.author }`, can't be passed as one of
  them. Pass them separately.

### Functions and hooks

| Code | What is fetched |
| --- | --- |
| `authorOf(todo).name` | `author { name }`, on the data you passed in |
| `cell<T, K extends keyof T>(row: T, key: K)`, called as `cell(todo, 'done')` | `done` |
| A hook that owns a query ([pattern 1](patterns.md#patterns)) | What every caller reads, in the hook's query |
| A hook that returns a mutation's or subscription's result | What every caller reads, in that operation |
| `todos.map(renderRow)`, `pick(todos).text` | The same as a function written in place |
| `<Row onSelect={(todo) => track(todo.status)} />` | `status`, with the fields `Row` reads |

A component that calls a callback with schema data fetches what the callbacks of **all** its callers
read. The function can be written in place, named, wrapped in `useCallback`, picked with
`a ? f : g`, or passed on through up to 8 components.

A hook must be called where it is named. One that sits in a `let` or arrives as a prop can't be
followed: pass what it returns. Arguments in a caller's reads must be constants. Move others into
the hook.

### Components

| Code | Followed |
| --- | --- |
| `<Widget todo={todo} />` with `Widget` picked by a condition, from an object, or passed as a prop | Yes: what every component it may be reads |
| `memo`, `forwardRef`, a library wrapper typed with the component's props | Yes |
| Your own wrapper that only renders `<Inner {...props} />` | Yes. Any other wrapper is an error: render the component where the data is passed |
| `lazy(() => import('./Details'))`, `next/dynamic` | Yes, when the path is written out. The parent's query fetches the fields before the code loads, also with `ssr: false` |
| [Context](components.md#data-through-context) made at the top of a module | Yes |
| [Live queries](definitions.md#queries-as-signals) made with `api.live()` | Yes |

### Lists and maps you fill

A list, `Map`, `Set` or object that the component makes and fills is followed: `list.push(todo)`,
`byId[todo.id] = todo`, `map.set(key, [...(map.get(key) ?? []), todo])`, or a `reduce` that starts
from `{}` or `[]`. So is one that a hook returns.

These are not, and give TACTIQL1001 or TACTIQL1007:

- a collection handed to a function in another module that may add to it;
- a list in a class field or at module level, which outlives the render;
- `push` into a list that something else may read, such as a readonly list you cast or immer's
  draft. Make a new list: `[...todos, todo]`.

### Lists of columns and cells

What every `cell` of a list of columns reads is fetched where you call the cells with a todo. The
columns may be in a module of their own:

```tsx
// src/columns.tsx
import type { ReactNode } from 'react';
import type { Todo } from './graphql';
export interface Column<Row> { title: string; cell: (row: Row) => ReactNode }
export const todoColumns: Column<Todo>[] = [
  { title: 'Todo', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author.name },
];

// src/TodoTable.tsx
import { todoColumns } from './columns';
import { startQuery } from './graphql';
export function TodoTable() {
  return (
    <table><tbody>
      {startQuery().todos({ limit: 20 }).map((todo) => (
        <tr key={todo.id}>{todoColumns.map((column) => <td key={column.title}>{column.cell(todo)}</td>)}</tr>
      ))}
    </tbody></table>
  );
}
```

```graphql
query TodoTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

A generic table component of yours works the same way:
`<Table rows={todos} columns={todoColumns} />`. The list must be a `const` that no module changes. A
`push` or an assignment to it anywhere in the project is an error that names the place
(TACTIQL1055). For table libraries, see [Tables](libraries.md#tables).

### Classes and methods

A method called with schema data fetches what that method reads. When the object may be one of
several classes, it fetches what the method reads in each of them: subclasses, implementations of an
interface, and classes of the same shape.

A class that stores data or callbacks in its constructor to use later is an error. Hand both to one
call: `render(rows, columns)`. Class components are not followed
([State, stores and class components](libraries.md#state-stores-and-class-components)).

### State, refs and stores

State, a reducer or a ref is followed while only its own component sets it. A setter you hand on, or
a store, is not: the object may come from a query that has changed since. Keep the id and look the
object up in the current data ([pattern 3](patterns.md#patterns)).

### Code the compiler can't see

When you hand data to a package or a declared function, its types decide:

- A type that names fields (`{ name: string }`) fetches those fields.
- A schema type is an error (TACTIQL1007), because its reads would not be fetched.
- A place typed so loosely that anything can be read, such as `any`, is an error too (TACTIQL1352).
  See [Libraries that read fields by name](libraries.md#libraries-that-read-fields-by-name).

### Assumptions

The compiler moves arguments and conditions to where the query starts. Code that breaks these
assumptions compiles, but can fetch with an old value or miss a conditional field:

- **Arguments and conditions stay the same until the read.** Don't change props, state or module
  data between `startQuery()` and a read. A write the compiler can see is an error (TACTIQL1004).
- **Reading a property has no effects.** No getter that gives something else each time, and no
  proxy.
- **Code out of sight doesn't change what you give it.** A library function is assumed not to write
  to its arguments.
- **A function that returns its argument's type reads nothing of it.** `proxy<T>(value: T): T`
  fetches only what you read of the result. A field that the package lists inside is not fetched.
- **A context has the same value where the query starts.** A provider between the query and a read
  is an error when the compiler sees it (TACTIQL1137).
- **A lazy component is the module its loader names.** A loader or alias swapped at run time is not
  seen.

### The check in development and tests

The compiled read computes each argument again where you wrote it, and throws when it differs from
what the query was started with. This catches what the compiler can't see, so keep it on in your
tests.

| Where | How to have it |
| --- | --- |
| Vite dev server, and Vitest with `@tactiql/vite-plugin` | On by default |
| `next dev` | On by default |
| `@tactiql/unplugin`, or a build you test | `tactiql({ verify: true })` |
| `tactiql transform` | `--verify` |

It also needs `NODE_ENV` other than `production` and the runtime guard on. Values are compared as
they are sent, as JSON. A `File` or `Blob` compares by name, type, size and last change.

To set it by hand in Vitest:

```ts fragment
// vitest.config.ts
import tactiql from '@tactiql/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({ plugins: [tactiql({ verify: true })], test: { environment: 'jsdom' } });
```

### Guards the query keeps, and those it cannot

The query is sent before the component renders. A condition known at that point becomes `@include`:
its fields are fetched only while it holds, and the query is asked again when it changes. Any other
condition is left out, and its fields are always fetched. Your component renders the same either
way.

| Guard | Example | Fetched |
| --- | --- | --- |
| A prop | `{detailed && <Details todo={todo} />}` | Only while it holds |
| State declared **before** `startQuery()` | `const [open] = useState(false); const q = startQuery();` | Only while it holds |
| State declared **after** `startQuery()` | `const q = startQuery(); const [open] = useState(false);` | Always |
| A call | `{isAdmin() && <Admin todo={todo} />}` | Always. Write `const ok = isAdmin();` before `startQuery()` |
| Query data | `{todo.done && <Details todo={todo} />}`, `selected === todo.id` | Always, for every item |
| A child's own state, or its prop given query data | `open` in `Details`, `<Toggled detailed={todo.done} />` | Always |
| `switch` | `switch (kind) { case 'new': return <Details todo={todo} />; }` | Always. Use `if` or `?:` on a prop |
| `.filter` before `.map` | `todos.filter((t) => t.done).map((t) => <Details todo={t} />)` | For every item |
| A type check | `isUser(result) ? <Person value={result} /> : null` | For that type (`... on User`) |

When a left-out guard covers a component, a hook, a list or a field with arguments, `tactiql check`
notes it (TACTIQL1342). You have three choices:

1. Compute the condition before `startQuery()`.
2. Let the part ask for its object itself, with `const more = startQuery(todo)` in the component.
   That is a request of its own, sent only where the component is shown
   ([The same object again, by its key](definitions.md#the-same-object-again-by-its-key)). A type
   without `node(id:)` needs `refetch: { Board: 'board' }` in the config
   ([as for a board](pagination.md#a-list-that-belongs-to-something)).
3. Keep it, with `// tactiql-ignore TACTIQL1342` on the line before.

To find such guards, run `tactiql print`, which lists each with its field count, or
`tactiql why <file>:<line>` on the read or the guard.

**Calls that widen a guard.** A condition is also left out when something between `startQuery()` and
the read may change what it tests. That includes running a function the compiler can't see, such as
a callback from a prop: `items.forEach(props.onItem)`. The field is then always fetched, so it is
never missing.

**An argument that can throw**, such as `a / b` on bigints, is computed under the guards of its
read. When those can't be computed where the query starts, it is an error (TACTIQL1015).

---

Next: [Persisted operations](persisted.md) · [All guides](README.md)
