# Costs

See what an edit does to your requests before you merge it, and what TactiQL adds to your bundle.

- [What a change costs](#what-a-change-costs): the operations snapshot and `tactiql diff`
- [What the runtime weighs](#what-the-runtime-weighs)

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
          [ "$HEAD_REPO" = "$GITHUB_REPOSITORY" ] || exit 0 # a fork's token can't comment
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
          HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}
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
| `left-alone` | A call's `refetch: false` or `refetch: ['User']` now leaves a query alone ([Lists](lists.md#each-form-of-refetch-with-a-list)) |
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
[the query can't keep](data-flow.md#when-a-condition-saves-a-fetch).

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
| Queries | `startQuery()` | 18.6 | urql alone |
| Queries on connect() | `connect({ url })` and its client in the `Provider`, as [Setup](setup.md) writes it | 5.4 | Queries |
| Mutations and events | `startMutation()`, `startSubscription()`, `api.accept()` | 17.6 | Queries |
| Optimistic updates | `optimistic` or `patch` in a call | 2.3 | Mutations and events |
| Lists | `insert` or `remove` in a call | 8.1 | Mutations and events |
| Parts that come later | `<Later>` (`@defer`) | 4.3 | Queries |
| Fields types return differently | a field that the types of a union or interface return with different types | 0.5 | Queries |
| Feeds | `startPages()`, `definePages()` | 10.8 | Queries |
| Normalized cache | `normalizedCache()` of `@tactiql/runtime/graphcache`, Graphcache included | 27.2 | Queries |
| Server rendering | `<Hydrate>` | 6.0 | Queries on connect() |
| Queries in Preact | `runtime: '@tactiql/runtime/preact'` | 17.7 | urql alone |
| Live queries, no view library | `api.live()` with `signals: true` | 22.4 | urql alone |

You pay for a feature only when you use it, in the chunk of the screen that uses it. The compiler
adds the import. The normalized cache is the one you turn on yourself.

Add the rows up. The app of [Setup](setup.md), which only reads, is the first three: about 35 KB, of which
urql is 11. "Live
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

---

Next: [What the compiler can follow](data-flow.md) · [All guides](README.md)
