# Costs and data flow

The operations snapshot, `tactiql diff` in review, and how far the compiler follows data.

## What a change costs

A small edit can be a large network change, and the code does not show it: the queries are
written from what the code reads. Two things show it. The **operations snapshot**,
`tactiql.operations.graphql` next to the config, lists every request the app sends, field by
field, with where each field is read and how many times it is fetched; it is committed, so a
pull request's own diff shows the cost of the change. **`tactiql diff`** says the same in words,
the most expensive change first.

A details panel given `todos.find(...)` that starts reading the todo's comments is one line
in the component and this in the snapshot's diff:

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

and this in `tactiql diff`:

```
$ tactiql diff
tactiql diff against origin/main (merge base 012345678): 1 operation changed.

ListQuery   src/List.tsx:9
  + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250
      read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`
      why every item: the object comes out of the list, so each item may be the one. When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  persisted id  7a918b8689e8 → cf6411874d27
```

The way out: the panel takes the id and starts a query of its own, for the one todo it shows.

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

How many items a list has is on its line. `up to 50` is what its `first`, `last`, `limit` or
`take` argument asks, `up to $limit` says a variable sets it, and `unbounded` says it has none:
the server decides how many come, and that is the line to look at in a review. Under two or
more lists with numbers, `at most 250` is their product: the most objects the field is fetched
for. The numbers go by those argument names, as an `Int`, because a schema cannot say which
argument limits a list: they are upper bounds, never counts. From the todos example's snapshot:

```text
search(text: $text) {  # list · unbounded
todos(limit: $limit) {  # list · up to $limit
comments(first: 2) @include(if: $showComments) {  # list · up to 2 · per item of todos(limit: $limit)
```

A changed limit is a change of cost in `tactiql diff`. With `todos(limit: 50)` and
`comments(first: 5)` under it, raising the limit to 500 reads
`~ todos(limit: 50) → todos(limit: 500)   up to 50 → 500 · at most 250 → 2500`; dropping
the argument reads `up to 50 → unbounded`. A new request lists each of its lists with its
bound (`list search(text: $text): unbounded`).

A mutation's document depends on its own call, and on the lists that declare `stableUnder` for
what it changes ([the cache](mutations.md#the-cache)). With `mutationResults: 'shared'` in the config, a read on a screen the mutation's result updates (one that holds the object by its
key) also changes the mutation's response and its persisted id, and `tactiql diff` names the
read:

```
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + done   in the response: src/Page.tsx:5 reads Todo.done (mutationResults: 'shared', or its list's stableUnder)
  persisted id  54dfb0e75906 → abb70a4d1f63
```

The kinds of change, most expensive first (the names `--fail-on` and `--json` use):
`new-operation` (a new request, with its lists and their bounds), `list-field` (a field
fetched per item of a list, with the lists, their page size and `at most` how many objects; a
`why every item` line when one item was picked out of the list),
`asked` (how often a `startQuery(todo)` is asked changed: `~ asked once per item of todos that
renders Details now (was asked once per Details mounted)`; a new one says it on its `new request`
line), `unconditional` (a field no longer under `@include`), `first-part` (a field that came later,
in a part of the response, now with the first part), `refetch` (a query a mutation now has asked
again, where its result patched it or its call's `refetch` left it alone: what `tactiql print
<mutation>` computes), `patch` (a call that now writes a field beside its result, `this mutation
now writes Ticket.commentCount itself; CommentCountQuery is asked again after it`), `field`,
`arguments` (with how a list's bound changed: `up to 50 → 500`), `shared` (a field a read
elsewhere puts in a mutation's response), `conditional`,
`later` (a field now in a part of the response, `<Later>`: `~ comments(first: 20) now arrives
later, in part TodoPage_Comments`), `retry` (what a `<Later>`'s retry of a part asks: `~ <Later>
TodoPage_Comments: a retry asks the part alone, by todo(id:): TodoPage_Comments_retry · id
…`, or the whole query and why; a new query says it on its `new request` line, and the part's
own operation is not a new request of its own), `patched`, `left-alone` (a query a call's `refetch: false` or
`refetch: ['User']` no longer asks: [Lists](mutations.md#lists-remove-and-insert)), `unpatch` (a call that no longer writes a field),
`deprecated` (a field the app fetched already that the schema now deprecates: `~ now deprecated:
title   in todos`; a field or request that comes says the deprecated fields in it on its own
line, `+ title (deprecated)`, `+ viewer { login name } (deprecated: login)`), `removed-field`, `removed-operation`. A changed persisted id is said once per operation.

- **The file.** One per config, a `.graphql` file with comments: every operation as it is
  sent, fragments merged in, sorted by name and fields by name, so one field read is one line
  added, with the `#@` line above it. After a field: `deprecated` when the schema deprecates it
  (`deprecated on Todo` for an interface's field that only the types named deprecate), `list` with `up to` how many items or
  `unbounded`, `per item of` the lists it is under and `at most` how many objects, why no
  read selects it (`key`, `for the cache`, `for other queries`, `first page of
  ...`), `later, in part <label>` where a part of the response starts (`<Later>`). Above it: where it is read, for a field under a list where the item came from, and a
  guard the query cannot keep (`fetched whatever "open" says (declared after startQuery())`,
  the TACTIQL1342 note's words): why every row pays for a field that looks conditional. A
  mutation ends with what each query does after it, and which a call's `patch` makes asked
  again (`patch writes Query.openCount`, as the request log says).
- **Places, not lines.** The file names a place as the module and the named functions around
  the code, outermost first: `src/TodoItem.tsx › TodoItem`, `src/TodoItem.tsx › TodoItem ›
  onToggle` for a named function inside it (an unnamed callback is its function's place).
  Reads of a field in one place are one entry. A line added above a read changes nothing in
  the file; a read moved to another function changes the lines that name it. `tactiql diff`,
  `tactiql why` and `tactiql print --fields` compile the working tree and give lines. `__typename` and aliases are left out.
  Operations only tests start are left out, as in the manifest; the id shown is the first 12
  characters of the persisted id (the manifest stays the one list of ids). Never edit it.
- **Keeping it current.** `tactiql codegen` writes it (it compiles the project, and writes
  nothing while there are errors); the Vite plugin while the dev server or a watch build runs,
  `@tactiql/unplugin` in watch mode (Rollup, Rolldown, webpack, Rspack, esbuild), and
  `withTactiql()` in `next dev` with webpack. A dev server writes it once saves settle, and a
  watch build once a build ends (whole, when the watch stops first), from the
  modules the save compiled again: the operations made of a changed module are made again, the
  others kept; only the first write, and the one after a schema change or a module with
  errors, checks the whole project. It makes the file a module or an operation at a time between
  its other work, and the Vite plugin makes no more of it from when a request comes until its answer starts: a page
  asked for meanwhile waits at most for the one under way. A save before it is done starts it
  again, and the file is written whole, at the end. esbuild does not say whether a context watches, so
  `--watch` and `serve` write it from the first rebuild on: after the first save, not at
  start (`tactiql codegen` does that). None writes a file that would be the same. `tactiql check`
  of the whole project fails when it is stale (TACTIQL1340) and names the command, and `tactiql
  check --fix` writes it as codegen does. After a merge conflict in it, run `tactiql codegen`: it
  never reads the old file.
- **Which projects.** Every project keeps a snapshot once the file is there: `tactiql codegen
  --snapshot` writes it the first time (`tactiql init` says so), and until then `tactiql check`
  notes that command (it does not fail). `snapshot: true` makes a missing file an error
  (TACTIQL1341), `snapshot: false` turns it off, `snapshot: 'path/ops.graphql'` puts it
  elsewhere.
- **`tactiql diff [--base <ref>]`** compiles the working tree and reads the base's snapshot with
  `git show` (no checkout, no install): where the branch left `origin/HEAD` (its merge base,
  named in the first line), or `--base`. A base without a snapshot: it says so and how to get
  one, exit code 0. `--markdown`: a line per operation with the details folded; `--json`:
  `{ base: { ref, commit, mergeBase }, operations: [{ name, kind, at, status, renamed?: {
  from, because?, parts?, through? }, id?: { before, after }, changes: [{ kind, field?, path?,
  limit?, perItemOf?, atMost?, lists?, cost?, provenance?, everyItem?, because?, before?,
  after?, query?, deprecated? }] }], counts }`;
  `status` is `added`, `removed`, `changed` or `renamed`: an operation whose module's name took
  a directory because a module of its file name came (`renamed: was PageQuery; its module's
  name took a directory, since src/admin/Page.tsx has the same file name`, and its new
  persisted id), one whose `<Later>` parts were renamed with the module of their component
  (`parts`: each label and retry operation, before and after), or one that kept its name and
  got another persisted id because a fragment it spreads was renamed (`through`: the files of
  those modules). Exit
  code 0, unless `--fail-on <kinds>` names a kind the diff has (1).

### In every pull request

A GitHub Actions job that puts `tactiql diff --markdown` in the job's summary and in one
comment on the pull request, updated on each push. It uses only `gh` and
`$GITHUB_STEP_SUMMARY`, and needs `contents: read` and `pull-requests: write` (a pull request
from a fork gets a read-only token: the summary is written, the comment is not).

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

`actions/checkout` and `actions/setup-node` are GitHub's own. In a monorepo, run it in the
package that has the config (`working-directory:`). Add `--fail-on new-operation,list-field`
to make those changes fail the check until someone looks.

## What the runtime weighs

What each feature adds to the JavaScript an app ships, in KB after gzip, measured on a
production Vite build of a small app per row with React or Preact left out. "On top of" names
the app it is compared with: a mutation is an app with one query and one mutation, measured
against the same app with the query alone.

Most rows build their own urql client, `new Client({ url, exchanges: [cacheExchange,
fetchExchange] })` in a `Provider`, so they show the feature alone. The setup this guide writes,
`connect({ url })` with `api.client` in the `Provider`, is the "Queries on connect()" row: an app
made that way ships that row on top of "Queries". "Server rendering" is measured on top of it;
"Live queries" uses `connect()` too and includes it.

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

A feature is loaded by the modules that use it, so a bundler puts it in the chunk of the screen
that does: the compiler adds `installFeeds()` from `@tactiql/runtime/feeds` above the operations
of a feed, `installMutations()` from `@tactiql/runtime/mutations` in a module with a
mutation, a subscription or a read of `api.accept`, `installLists()` from
`@tactiql/runtime/lists` in a module with a call that has `insert` or `remove`,
`installPatches()` from `@tactiql/runtime/patches` in one with a call that has `optimistic` or
`patch`, `installLater()` from `@tactiql/runtime/later` above a query with a part that comes
later (`<Later>`), and `installApiCalls()` from `@tactiql/runtime/api-calls` in a module that calls
`api.preload()`, `api.pages()`, `api.watch()` or `api.setDirectives()`. A feature loaded after a
screen's queries mounted (a lazy route's chunk) does what it does when it was there from the start, with the same requests. Code the compiler does not
compile (a test that builds operations by hand) installs a feature itself,
`import { installFeeds } from '@tactiql/runtime/feeds'; installFeeds();`; a call that needs a feature nothing installed throws an error that names this import.
`@tactiql/runtime/testing` installs every feature.

A normalized cache is the one feature an app turns on itself. `connect({ url })` uses urql's
document cache; an app on Graphcache puts `normalizedCache()` from `@tactiql/runtime/graphcache`
among its client's exchanges in place of Graphcache's own `cacheExchange()`, with the same
options:

```ts
// src/client.ts
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { fetchExchange } from 'urql';
import { connect } from './graphql';
import { graphcache } from './graphql.cache';

const updates = {}; // your Graphcache updates
export const api = connect({ url: '/graphql', exchanges: [normalizedCache({ ...graphcache, updates }), fetchExchange] });
```

- `normalizedCache(options)` is one urql exchange, for `connect({ exchanges })` or a
  `new Client({ exchanges })` of the app's: Graphcache's `cacheExchange(options)` with
  `afterCacheExchange()` right after it, and around it what keeps the results of other values
  of the config's operation directives out of the normalized cache. Given an exchange in place
  of options, it holds that one: `normalizedCache(offlineExchange({ ...graphcache, storage }))`.
- It installs the mutations feature as well: on a normalized cache TactiQL follows every
  mutation the app sends, urql's `useMutation` included.
- `@urql/exchange-graphcache` is an optional peer dependency of the runtime, imported by this
  entry alone: an app on the document cache ships none of it.
- Graphcache's own `cacheExchange()` on a client where TactiQL sees what the cache forwards
  (`connect()`, or one with `afterCacheExchange()`) throws at the first query, in production
  too, with the line to change. On a client of your own without `afterCacheExchange()`,
  development says the line once, at the first query the cache asks again from its own data.
  `afterCacheExchange()` stays for the document cache and caches
  of your own; on a client with `normalizedCache()` it does nothing.
- A cache of your own in `connect({ exchanges })` (neither urql's `cacheExchange` nor
  `normalizedCache()`) holds results of the client's directive values only: a query sent in
  other values (a call's own `directives`) fails with an error that names the line to use
  instead, and is not sent. An app whose operations all use the client's values never sees it.
- In tests, `mockClient(fixture, { exchanges: [normalizedCache({ ...graphcache })] })`; the
  fixture client keeps the document cache by default.

The numbers are measured again by the repository's tests, so they change with the code.

## Data flows the compiler follows

Schema data can move through your code; the compiler follows it back to the query that fetches it:

- **Reassignments and destructuring:** `let todo = a; todo = b` selects on both. A variable that changes after the query starts can't be used as a query argument.
- **Narrowing:** `node.__typename === 'User'`, a type predicate (`function isUser(x: unknown): x is User`) or an assertion function narrowing an interface or union to one of its types selects through an inline fragment (`... on User { name }`). Narrowing data to a type it cannot be (`isUser(todo)` with a `Todo`, or `Todo & { name: string }`) is an error (TACTIQL1085), since the read would select nothing.
- **Computed keys:** `todo[key]` works when `key` is typed as a field name or a union of field names (`'text' | 'done'`). A project helper such as `cell<T, K extends keyof T>(row: T, key: K)` that reads `row[key]` can take the name from its caller. For example, `cell(todo, 'done')` selects `done`. A helper that takes a list, such as `pluck<T, K extends keyof T>(items: readonly T[], key: K)`, works the same way for each item, also through a copy (`[...items].sort(...)`), a loop or a `reduce`. When it returns the items, or a `Map` or object of them that it builds (a `groupBy`, a `keyBy`), what the caller reads of the result is selected on the list it passed. This works for scalar fields without arguments. For a field with arguments or nested data, read the values where their types are known and pass those values to the helper.
- **Copies, rest elements and structural types:** `{ ...todo }`, `const { text, ...rest } = todo`, or a prop typed `{ name: string }` select the fields that are read or that the type names. A prop or parameter typed with some of a schema type's fields (`todo: Pick<Todo, 'text' | 'author'>`, `Omit<>`, `Partial<>`, `Readonly<>`, an interface extending one) selects the fields it names, and what the function reads of an object field among them (`todo.author.name`) is followed, as for a prop typed `Todo`; a field with arguments in such a type (`note` of `Omit<Todo, 'id'>`) is TACTIQL1016: leave it out of the type. A copy passed to a function that takes the whole object (`done({ ...todo, text: 'x' })`) selects what it reads on `todo`; a copy that also holds other schema data (`{ ...first, author: second.author }`) is TACTIQL1007: pass the data itself, and the rest as a parameter of its own.
- **Return values:** `authorOf(todo).name` selects `author { name }` on the data you passed in. An overloaded function or method is followed into its implementation. A function returning an object (`const { todos } = useData(props)`) works per property, and so does one returning objects it makes around each item with `map` (`todos.map((todo) => ({ todo }))`).
- **Custom hooks with their own query** ([pattern 1](queries.md#patterns)): what each call of the hook reads is merged into the hook's query, so the fields callers read are fetched by the hook. The same goes for a hook that returns a mutation or subscription result: an event, a reducer's value, or a function that performs the mutation (`return (text: string) => mutation.addTodo({ text })`), alone or in an object; each caller's reads of what it gives are merged into the hook's operation. A caller that reads fields already selected leaves the document (and its persisted id) unchanged; `tactiql print` lists each caller's reads as `# merges OpenTodos_useOpenTodos`, and `tactiql why` names the caller. A hook may also be called through a `const` (`const useData = useViewer`), a property of a `const` object literal the module does not assign (`hooks.useViewer()`), or either branch of a conditional (`(mine ? useMe : useViewer)()`, which merges into both queries). A hook in a `let` or passed as a prop can't be tracked: call it where it is named and pass what it returns. Field arguments inside such reads must be constants; move dynamic ones into the hook.
- **Render props and callbacks:** a function passed to a project component that calls it with schema data is followed to its reads. With `Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void })` calling `onSelect(todo)`, `<Row todo={todo} onSelect={(t) => track(t.status)} />` selects `status` in `Row`'s fragment, merged there rather than sent as a fragment of its own, so a caller that reads fields already selected leaves the document and its id unchanged (`tactiql print` shows `# merges List_onSelect_t`, `tactiql why` names the caller). Calls as `props.renderItem(item, index)`, `items.map(renderItem)` and `onSelect?.(todo)` work the same way. The function may be written inline, named, wrapped in `useCallback`, or picked by a condition (`a ? f : g`); components that pass the callback on (`<Row onSelect={onSelect} />`, `{...rest}`) are followed, up to 8 of them. When several callers pass a function for the same prop, the fragment selects what any of them reads. What the callee reads from the result (`pick(todos).text`) is selected on what the functions passed return. An exported component that nothing in the project passes a callback to compiles: a caller outside the project gets what its fragment selects, and the development guard throws on a read of anything else. A generic callee (`<T>(props: { items: T[]; renderItem: (item: T) => ... })`) or a library function passes on only what it is given alongside, and a callback typed with some fields (`(todo: Pick<Todo, 'id' | 'status'>) => void`) selects those where it is called. Errors, each with its fix: a callee whose code is out of sight and that is not generic (TACTIQL1018), a callee that keeps the callback and calls it later (TACTIQL1007, TACTIQL1018), a function picked at runtime (`props.handlers[kind]`, TACTIQL1055), and a callback that returns data it does not get through its parameters (TACTIQL1056). Higher-order components are seen through when they render what they wrap with the props they are given: `memo`, `forwardRef`, a library's wrapper typed with the component's props (`withErrorBoundary(Item)`), and a project wrapper whose returned component renders `<Inner {...props} />` and uses `props` for nothing else. Any other wrapper is an error that says so (TACTIQL1007): render the component where the data is passed to it.
- **Context:** a module-level context made with `createContext()` whose value holds schema data: what its readers read is added to the query of every provider (see [Data through context](queries.md#data-through-context)). A value every query can compute for itself (a module-level const or signal, a context read) may be a field argument in a fragment (see [Values every query can compute](queries.md#values-every-query-can-compute)).
- **Live queries:** what any module reads from `export const todo = api.live(definition, arg)` (its `data` signal, in components, effects, `computed()`, through props of the data or its signal) is added to the definition's operation (see [Queries as signals](definitions.md#queries-as-signals)).
- **Built-ins that box data again:** `Object.entries`, `Object.values`, `Object.fromEntries`, `structuredClone`, `new Map(...)` and `.get()`, a `new Set(...)` (iterated, spread, `.values()`, `Array.from`), `Object.groupBy` and `Map.groupBy` hand on the data they are given, also inside objects the code makes, at any depth (`Object.entries({ a: { todo } })`, `structuredClone({ list: todos })`, `new Map(todos.map((todo) => [todo.id, { todo }]))`, `Map.groupBy(todos.map((todo) => ({ todo })), (box) => box.todo.author)`), so reads of what they return select on it. So do callbacks that make boxes: `Array.from(todos, (todo) => ({ todo }))`, `todos.flatMap((todo) => [{ todo }])`, and a `reduce` that starts from `[]` or from an object holding data (`todos.reduce((list, todo) => [...list, todo], [] as Todo[])`, `list.concat(todo.author)`), and `let list = []; list = list.concat(todos)`. A generic function of the project that only hands its parameter to one of them (`function uniq<T>(items: T[]) { return new Set(items); }`) is followed per call, like any other. A list field with optional arguments read as a plain property (`query.todos`) is data wherever it is handed, not a function.
- **Lists and collections the code fills:** a `[]`, `{}`, `new Map()`, `new Set()`, `new WeakMap()`, `m.get(key) ?? []`, a new list a built-in gives (`todos.filter(...)`, `todos.map(...)`, `Array.from(todos)`), or one a function of the module or `useMemo` makes, in a binding, filled with `push`, `unshift`, `splice`, `set` (keys and values) or `add`, or by index (`list[i] = todo`, `byId[todo.id] = todo`), selects on what is put in when it is read: taken apart (`const [first, ...rest] = list`), iterated, or returned, also in an object (`return { open, done }` of a hook). Puts through a `const` that names it again (`const out = list; out.push(todo)`), either branch of a conditional (`(todo.done ? done : open).push(todo)`), a list in an object made there (`acc.open.push(todo)` on `{ open: [], done: [] }`), a list of objects (`rows.push({ todo })`), and the lists of a `Map` or record filled by key count too: `m.set(key, [...(m.get(key) ?? []), todo])`, `rec[key] = [...(rec[key] ?? []), todo]`, `(rec[key] ??= []).push(todo)`, `if (!m.has(key)) m.set(key, []); m.get(key)!.push(todo)`, `const list = rec[key] ?? (rec[key] = []); list.push(todo)`, a list in a `const` object returned by a hook (`const lists = { open, done }`), and the accumulator of a `reduce` that starts from `{}` or `[]` (`(acc, todo) => { acc[todo.id] = todo; return acc; }`). Read back with `for…of`, `for…in`, `m.get(id)`, `m.values()`, `Object.values`/`entries` or `Array.from(m, …)`. A list taken out of it and filled is one of its lists, whatever reads them reads what goes in: by key (`const list = m.get(key); if (list) list.push(todo)`, `rec.own.push(todo)`), by iteration (`for (const list of m.values())`, `for (const [key, list] of m)`, `Object.entries(rec)`), in a callback written there (`m.forEach((list) => list.push(todo))`), in a Map of Maps (`m.get(a)!.get(b)!.push(todo)`), or by a function of the module that puts in only what it is given (`addTo(m, key, todo)`). Handed to a function of another module, a function named where its lists are handed out (`m.forEach(fill)`), a function that puts in what it is not given, or kept somewhere else (an object, a closure, a prop, another list), which could put more in, before or after it is filled, it cannot be traced: TACTIQL1001 says where it went and what to write. Data put into a list that something else may read is TACTIQL1007 where it is put in: a readonly list cast (`(todos as Todo[]).push(todo)`), the draft of immer's `produce`, a list inside an item of another list (`sections[0].rows.push(todo)`), or one two objects down. Make a new list instead: `[...todos, todo]`. A list in a class field or at module level keeps data across renders, and is TACTIQL1001 too: make it in the function that reads it.
- **Callbacks held in the items of a list:** column definitions (`<Table rows={todos} columns={[{ cell: (todo) => todo.text }]} />`) select what each `cell` reads where the table calls it, written inline or in a `const` the module does not change, also one passed to several tables. A list of another module the code calls the cells of itself (`todoColumns.map((column) => column.cell(todo))`, below) is followed too, when every use of it, and of what is taken from it, in every module of the project is a read: a member read or called, an array method that does not change it (whose callbacks and result are followed in turn), `for…of`, a `const` for it or an item, a copy (`{ ...column }`), a library function, or a function or component of the project that only reads it. Anything else (an assignment through an item however it is reached, `push` however it is called, a `let` for it, a `return` of it) is TACTIQL1055 naming the place (a module that loads it with `import()` or `require()` counts as one that changes it). The same holds for an object of functions (`cells.text = other` where it is imported, `Object.assign(cells, ...)`, `cells[key] = other`, through a re-export or `import * as`). Another module's list handed to a generic table (`table(todos, todoColumns)`) is followed the same way: what its cells read is selected on the rows passed with it. A list from out of sight whose items hold such callbacks, an object holding one that comes from state or `any`, or a list some module adds to, is an error (TACTIQL1055). Whether a generic type of the project holds data is read off its structure: `Column<Todo>` with `cell: (row: Row) => ReactNode` takes a todo and holds none, while `{ value: Row }` or `get(): Row` holds one (a method of a generic interface returns what the object was made with: reading through it is TACTIQL1001).
- **Methods:** a method called with schema data (`base.render(todo)`, `this.draw(todo)`, `pickRenderer(kind).render(todo)`) selects what the method of every class or object of the project the receiver may be reads: the one its own class declares, an override in a subclass in any module, a class or object literal implementing an interface, each implementation of an abstract method. On an instance the compiler follows to where it is made (`new Circle()`, a `const` holding one, what a function of the project returns, `Object.assign(r, { render })`), that one; on anything else (a parameter of a class type, which a caller out of sight may fill; a factory or singleton of another module, a `let`, a field, a hook's value, `map.get(key)`), every class and object of the project of that type, matched as TypeScript matches types, by shape (a class whose methods have the same signatures counts too); a class only test modules (the config's [`tests`](testing.md#what-a-test-reads): `*.test.ts`, `*.spec.ts`, `__tests__/`, ...) make counts only for calls in test modules. What such a call returns is what any of them may return. Static methods (`F.format(todo)` with `F: typeof Format`, `this.format(todo)` in an inherited static method), the class a mixin returns and class expressions (`const Done = class extends Base {}`) count as any class does; their methods' fragments are named after the `const` or the mixin that holds the class. Arrow-function fields (`render = (todo: Todo) => ...`, also `static`), `#private` methods and methods named by a symbol (`[render](todo)`) count as methods. A class that keeps what its constructor is given in a field to use later (`new Table(columns).render(todos)`, `new TodoView(todo).title`) is an error saying to hand the data and the functions to one call (`render(rows, columns)`, `title(todo)`). An abstract or interface method nothing of the project implements is an error (TACTIQL1007). The same holds for guards and writes: an override that runs a function out of sight widens the guards around the call, also where a function of the project makes the call (`this.each(f)` in a template method, a helper on a shared instance), and one that writes what an argument was computed from is TACTIQL1004.
- **Components picked at run time:** `<Widget todo={todo} />` with `Widget` a `const` or `let` picked by a conditional, an object or list of the project (`widgets[kind]`), a prop, a function of the project that returns one or returns what it is given (`passOn(DoneWidget)`, also of another module), or `memo()`/`forwardRef()` of one selects what every component it may be reads. A tag the compiler cannot follow to the components of the project (a computed destructuring) is TACTIQL1055, naming it.
- **Components loaded lazily:** a component made with `lazy()` (React, `preact/compat`) or `next/dynamic` selects in the query that renders it what it would select imported: the document is the one a static import gives, and the code still loads later (`lazy` never makes a field `@defer`). The loader is read when it is written in the call or in a `const` (of the module or imported): `() => import('./Details')` (the default export), `.then((m) => m.Details)`, `.then(({ Details }) => Details)`, `.then((m) => ({ default: m.Details }))`, `async () => (await import('./Details')).Details`, `async () => ({ default: (await import('./Details')).Details })`, and `dynamic({ loader })`. `memo()` and `forwardRef()` around or inside it, fragment arguments and conditions work as for a component imported; `tactiql why` names the hop (`through lazy(() => import('./Details'))`), and a change to the module loaded compiles the parent again. `ssr: false` and `loading` change nothing: the fields are fetched by the query on the server all the same. A loader the compiler cannot read (a path in a variable or a template, a loader handed in as a prop or argument, a module outside the project) is TACTIQL1055: write the loader in place with the path written out, or pass the component an id and start its own query there.
- **Named render functions** (`todos.map(renderRow)`, `const renderRow = (todo) => ...`) are followed like ones written in place, fragment arguments included.
- **Plain data next to schema data:** `<FilterChoices {...view} />` with a plain object, a query root or a feed in a hook's dependency list (`useMemo(..., [todos])`), and fixtures in tests (see [Testing](testing.md#testing)) select nothing.
- **Data handed to code out of sight** (a declared function without a body, a component held in a variable) is checked against the type it declares: a loosely typed place (`unknown`, a type parameter) selects nothing, a structural type selects the fields it names, and a schema type is an error (TACTIQL1007), since whatever that code reads would not be fetched.

Values that live across renders are followed only where their own component sets them: a `useState` whose setter is only called there (its value the data, a list of it, or an object with the data in a member, `{ step: 2, todo }`), a `useReducer` whose reducer is the module's and whose `dispatch` is only called there, a `useRef` used only as `ref.current` there and assigned whole (a list typed `readonly Todo[]` collects rows with `seen.current = [...seen.current, todo]`, not with `push`). Others (a setter, a `dispatch` or a ref handed on, store hooks) are not traced: they may hold data of a query that has changed since. Keep the id and look the object up in the current data ([pattern 3](queries.md#patterns); a reordered list and a store are in [State, stores and class components](queries.md#state-stores-and-class-components)). Context is followed.

A column registry: columns as objects with a function that renders a cell, in a module of their own.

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

What every `cell` of the list reads is selected where a cell is called with a todo: the list
may be in another module, iterated with an array method or `for...of`, as long as it is a
`const` holding a list written out that no module adds to (`todoColumns.push(...)`,
`todoColumns[0].cell = ...` anywhere in the project is TACTIQL1055 at the read, naming that place). A generic
table component (`<Table rows={todos} columns={todoColumns} />`, `table(todos, todoColumns)`)
follows the columns it is handed, written in the module that renders it or a registry of
another module that no module writes to, on the rows handed with them.

However the call reaches a function of such a list or object, what every function it may run
reads is selected: destructured (`({ cell }) => cell(todo)`), named (`const render = column.cell`),
by index (`todoColumns[i].cell(todo)`) or computed key (`cells[key](todo)`: each property `key` may
name), through `Object.values`/`Object.entries`, `filter`, `slice`, `find`, a spread into another
list, mapped out (`todoColumns.map((column) => column.cell)`), or handed to a function of the
project that calls it. A call with data of a function the compiler cannot follow to every
function it may be is TACTIQL1055, never a call of the first one: a function a call returns, one a
`Map` holds, a callback a function of the project calls with the items. A function of the project
run through `.call()`, `.apply()` with a list written out, or `.bind()` whose result is only called
is followed as the call it is; data handed as `this` is TACTIQL1055.

### Assumptions

What the compiler cannot see, it assumes. Code that breaks these assumptions compiles, but may fetch with stale arguments or skip a conditional field:

- **Arguments and guards are stable and free of effects.** A field's arguments and the conditions a read depends on (`if`, `?:`, `&&`, `||`, `??`) are evaluated once more where the query starts. They are assumed to have the same value there as at the read, and evaluating them is assumed to change nothing. Property reads are assumed to be plain: no getters that return something different each time, and no proxies. Components and hooks must be pure while they render anyway, so code that changes props, state or module data between `startQuery()` and a read is already broken; objects made during the render are the ones to change.
- **The compiler rejects the writes it can see land on an argument.** A write between the start of the query and the read is an error (TACTIQL1004, at the write) when it lands on the value an argument reads, on a property on the way to it (`p.opts = x` for `p.opts.size`) or inside it (`p.filter.done = true` for `filter: p.filter`), and the compiler can tell it is that object: the binding itself; a `const`, a `let` never assigned again, or a destructured name for it; a member of a literal or of a spread copy that holds it; what a project function returns of its parameter, `Object.assign` or `Object.freeze` of their target, `list.sort()` of the list, `list.at(0)`; an element in `for...of` or in an array method's callback; and a project function, method, getter, setter or constructor that writes its parameter, `this` or a module-level object. A write is an assignment, `++`, `delete`, a destructuring assignment, `Object.assign`, `Object.defineProperty`, `Reflect.set`, or a method such as `push` (a list's `length` and its elements change each other). A write after the read, or in a block that returns or throws before it, or that `break`s out of a block, loop or `switch` that holds the read (and of every loop around it), does not count, nor one on a branch the read is not on (the other side of an `if` or a `?:`), in a `finally` whose `try` returns, or on an element at an index the compiler cannot name (`rows[i]`, an array method's callback) when the read is of one element; assigning a function (`el.onclick = () => ...`) does not run it. Writes before the query starts are done by then. Everything else compiles and is left to the argument check: a `let` assigned another object on some ways only, an object kept in a container or a closure, a generator, a proxy, a bound function, a callback a helper calls, a getter or setter reached through brackets, a constructor that returns what it is given, two parameters that are one object.
- **The argument check is on in development and in tests.** It is the guarantee for what the compiler cannot see: the compiled read computes each argument again where you wrote it and throws when it differs from what the query was started with. Vitest with `@tactiql/vite-plugin` has it (Vitest runs a Vite dev server, where `verify` defaults to on). With another runner, or a test of compiled output, compile with `verify: true`: `tactiql({ verify: true })` for the Vite plugin and `@tactiql/unplugin`, `tactiql transform --verify`, `compiler.transform(file, code, { verify: true })`. Keep `NODE_ENV` other than `production` there and leave the runtime guard on. Variables are compared as they are sent, as JSON, copied when the request is made (each page of a feed with its own); a `File` or `Blob` of a multipart upload compares by its name, type, size and last change. When a cache hands out one object at two places of a response (a normalized cache does, for the same entity), the check cannot tell which place a read came through: it passes when the arguments are those of either place.

  ```ts fragment
  // vitest.config.ts
  import tactiql from '@tactiql/vite-plugin';
  import { defineConfig } from 'vitest/config';

  export default defineConfig({ plugins: [tactiql({ verify: true })], test: { environment: 'jsdom' } });
  ```

- **A guard any write may change is widened.** A condition that would become `@include` is not trusted when anything between the start and the read may write what it tests (a property of the same name, on an object the compiler cannot prove is another, including a list's `length` for an element test): the field is fetched whatever the condition is, so it is never missing. The rule for calls: **a call widens the guards around it when it runs, or is handed, a function whose code is not in the project — or a value that could hold one.** So `items.forEach(f)`, `new Promise(f)`, `useMemo(f, [])`, `useState(f)`, `JSON.parse(text, f)` or a library's `ext.iter(f)` widen when `f` comes from a prop, a parameter, a `let` or object property something reassigns (an object's, in any module, or through `import()`), or anything else whose code the compiler cannot follow to every function it may be, while the same calls with a callback written there or a project function by name do not. A value that could hold one counts the same: an object or list handed to a library (`lib.each({ onItem: f })`, `lib.all([g, f])`, `new Lib({ render: f })`), an instance of a project class whose method runs one (`lib.adopt(new Runner(f))`), and a getter or setter `Object.defineProperty` puts on an object (`{ get: f }`), wherever its properties are read after. So does a call the compiler cannot see into (a bound function, one held in a prop or made by another call, `f.call()` of one, `new` of a class held in a variable or only declared, a tagged template, a `for...of`, a spread, array destructuring, `yield*` or a built-in that iterates (`Array.from`, `new Set`, `new Map`, `Promise.all`, `Object.fromEntries`) of an iterator made elsewhere, such as a generator, a getter or setter that makes one; code the language runs for an object it converts to a primitive, `+v`, `` `${v}` ``, `v == 1`, `v + ''`, `v < 1`, `o[v]`, `String(v)`, `JSON.stringify(v)`, unless `v` is a primitive by type, a literal written there, or an object of a type the language declares such as a `Date`; `await` of a thenable that is no `Promise`; `instanceof` of a class with a static `Symbol.hasInstance` or one held in a variable; a decorator, a `using` declaration), and a project function or constructor that makes one, however deep (a helper that runs the callback it is given, unless the callback is one the compiler sees), unless the condition reads only locals that never left the function: an object literal never handed on, with every object on the way to what is read made in it too (`local.settings.on` with `local = { settings }` counts as `settings`) and no getter; and a library function handed what the condition reads, at that place or in a project function it calls (a helper that hands its parameter to a library widens where it is passed what the condition reads, not where it is passed another object). Calling a hook, a built-in of the language or a project function that calls nothing out of sight does not widen when it is handed no such function (nor a hook or built-in that keeps the function for later, `useEffect`, `useCallback`, `setTimeout`, `then`, `list.push(f)`), nor a project constructor that runs a callback written there, nor rendering JSX: a component runs after the render that made the element, and a handler or an effect after that, whether it writes what the condition reads or calls. That costs a little over-fetching and is never an error.
- **A signal written after rendering starts the query again.** Setting a signal's `.value` (`@preact/signals`) in a function handed to an event handler, an effect or `useCallback` is not a write between the start and the read: it re-renders, and the query starts again with the new value. Any other write of a signal counts like the writes above.
- **A context reads the same where the query starts.** A fragment's `useContext(Ctx)` argument is computed again where the query starts; a provider of `Ctx` between the two gives the read another value. The compiler rejects the providers it sees on the way, also in a function or component the element is handed to, or a method an interface call may run (TACTIQL1137); the development check catches the rest at the read, naming the context.
- **Code out of sight does not change what it is given.** A function whose body the compiler cannot see (a library, a declaration) is assumed not to write the objects it is given, apart from the built-ins above and `Map` and `Set` methods (which change `size`); a function handed to it may run at any time. When it does write an argument's value, the argument check throws at the read.
- **A package's function that gives back what it is given reads none of it.** A function out of sight that returns its argument's type (`proxy<T extends object>(value: T): T`) is assumed to read nothing of the data on the way through: what your code reads of the result is fetched, and a field the package enumerates inside but your code never reads is not, while a function given the data that returns anything else is an error unless its types name the fields it reads (TACTIQL1352).
- **An argument that can throw stays where it is guarded.** A value that may throw (`a / b` on bigints, `key in object`) is evaluated at the start only under the guards of its read; when the guards themselves cannot be evaluated there (a loop, a `try`, a `return` before the read), it is an error (TACTIQL1015).
- **A lazy component is the module its loader names.** `lazy(() => import('./Details'))` and `dynamic(...)` are compiled as if `./Details` were imported: its reads are selected by the query that renders it, before its code arrives. A bundler alias or a loader swapped at run time that loads another module is not seen; with `ssr: false` the server still fetches the fields, and the component reads them once it loads.

### Guards the query keeps, and those it cannot

A query is sent before the component that starts it renders. A guard it can compute there becomes
`@include`: what it covers is fetched only while it holds, and the whole query is asked again when it
changes. A guard it cannot compute is left out, and what it covers is fetched whatever it says. The
code works either way; what changes is what is fetched, for every item of a list the guard is in.

| The guard | Example | What is fetched | Said in `check` |
|---|---|---|---|
| A prop | `{detailed && <Details todo={todo} />}` | `@include`: only while it holds | — |
| State declared before `startQuery()` | `const [open] = useState(false); const q = startQuery();` | `@include`; the query is asked again when it flips | — |
| State declared after `startQuery()` | `const q = startQuery(); const [open] = useState(false);` | whatever it says | note TACTIQL1342, with the line it is declared on and what moving it does |
| A call | `{isAdmin() && <Admin todo={todo} />}` | whatever it says | note TACTIQL1342, with `const ok = isAdmin();` before `startQuery()` when the call could move there (around a root field: warning TACTIQL1101) |
| Query data | `{todo.done && <Details todo={todo} />}`, `selected === todo.id`, `if (...) ... else if (...)` | whatever it says, for every item | note TACTIQL1342 |
| A child's own state, or its prop given query data | `open` in `Details`; `<Toggled detailed={todo.done} />` | whatever it says | note TACTIQL1342, at the value passed for a prop |
| Around a hook or function given the data | `todo.done ? summary(todo) : null` | whatever it says | note TACTIQL1342 |
| Around a list, or a field with arguments | `{open && todo.comments({ first: 3 }).map(...)}` | whatever it says | note TACTIQL1342 |
| A `switch` case or `default` | `switch (todo.status) { case 'new': return <Details todo={todo} />; }` | whatever it says (a switch on a prop too: an `if` or `?:` on it is `@include`) | note TACTIQL1342 |
| A `.filter` before a `.map` | `todos.filter((t) => t.done).map((t) => <Details todo={t} />)` | for every item | note TACTIQL1342 |
| Around one field | `{todo.done && <s>{todo.text}</s>}` | whatever it says | — |
| Whether an object is there | `{todo && <Details todo={todo} />}` | nothing to keep: no object, no fields | — |
| One of several places of the same part, another with no guard | `{todo.done && <Details todo={todo} />}<Details todo={todo} />` | the other place fetches it anyway: the guard saves nothing | — |
| A type check, a module constant | `isUser(result) ? <Person value={result} /> : null`, `SETTINGS.detailed && ...` | the type check is `... on User`; a constant is the same in every query | — |

Every guard that is left out, noted or not, is said where its fields are asked about: `tactiql print
--fields` names it on every field it covers (`ignoredGuard`, with its place, why, the element or call
it is around, the value passed for a fragment's prop and the list it is in), the summary of `tactiql
print` lists each one with its field count, and `tactiql why` says it on a read it covers ("fetched for
every item of todos whatever "todo.done" says (query data, src/List.tsx:14)") and on the guard itself
(`tactiql why src/List.tsx:14:13`: the fields it does not decide). A dev server (Vite, Next) and the
unplugin's watch modes (webpack `--watch`, Rollup and Rolldown `watch`, an esbuild context) print a
note once, on the save that brings it; a one-off build prints none. The note names three ways to write it: compute the
guard before `startQuery()`; have the part read its object again by its key, `const more =
startQuery(todo)` in the component (a request of its own, sent only where it is shown: [The same
object again, by its key](definitions.md#the-same-object-again-by-its-key)), or the config line its type needs
for that (`refetch: { Board: 'board' }`, [as for a board](pagination.md#a-list-that-belongs-to-something)); or keep it with `// tactiql-ignore TACTIQL1342` on the line
before (or `diagnostics: { TACTIQL1342: 'off' }` in the config for the whole project). A component
given only its object's key fields is not noted: it fetches nothing the guard would save.

A computed key is the same kind of cost: `todo[k]` with `k: keyof Todo` selects every field the key
can name, a list or an object whole (TACTIQL1343, a warning). Type the key as the fields it reads.

---

Next: [Adopting TactiQL](adopting.md) · [All guides](README.md)
