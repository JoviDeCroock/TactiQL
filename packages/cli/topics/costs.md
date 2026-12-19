# tactiql agents costs: what a change costs on the network

The compiler writes the queries from what the code reads, so a small edit can be a large network change: a field
read on one item picked out of a list is fetched for every item, and a read on one screen can grow a mutation's
response on another. Two things make it visible: the operations snapshot, a committed file whose diff a reviewer
reads, and `tactiql diff`, which says the change in words.

## After a change: `tactiql diff`, and its cost lines in your summary

```
$ tactiql diff
tactiql diff against origin/main (merge base 012345678): 1 operation changed.

ListQuery   src/List.tsx:9
  + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250
      read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`
      why every item: the object comes out of the list, so each item may be the one. When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  persisted id  7a918b8689e8 → cf6411874d27
```

- It compiles the working tree and compares it with the snapshot committed where the branch left the base
  (origin/HEAD; `--base <ref>` for another). The most expensive change comes first: `new request`, a field
  `per item of` a list (with its page size), a field no longer under `@include`, a query a mutation now asks
  again, a field, arguments changed, a field a read elsewhere puts in a mutation's response; then the cheaper ones.
- In the summary of the work, quote the lines with `new request`, `per item of` and `in the response`, and say why
  each is needed. A `why every item` line has its fix in it: do it unless every item is shown anyway.
- `--json` for tools, `--markdown` for a pull request comment, `--fail-on list-field,new-operation`: exit code 1. `tactiql diff <files>` after each edit: the same lines for the operations those files start or are part of.

## The snapshot: `tactiql.operations.graphql`

- One line per field of every request, in a stable order; after it `list` with `up to 50`, `up to $limit` or `unbounded`
  (by first, last, limit, take: upper bounds), `per item of ...` with `at most` how many objects, or why no read selects
  it (`key`, `for other queries`); above it `#@ read at src/TodoItem.tsx › TodoItem` (module and named functions; `tactiql diff` gives lines), where a list's item came from, a guard the query cannot keep (TACTIQL1342).
  A mutation ends with what each query does after it (`asked again: list of Todo`, `patch writes Todo.done`).
- `tactiql codegen` and the dev plugins (Vite, the unplugin in watch mode) write it; `tactiql check` fails when it is
  stale (TACTIQL1340), and `tactiql check --fix` writes it. Never edit it; after a merge conflict in it, run `tactiql codegen`. Commit it with the change.
- `tactiql check <files>` does not look at it: a snapshot is of the whole project, and a check of some files is not.
- The first time: `tactiql codegen --snapshot`, then commit the file (until then `tactiql check` notes the command);
  `snapshot: false` in the config turns it off. Operations only tests start are left out.

## A field fetched for every item: pass the id

A details panel given `todos.find(...)` adds what it reads to every item of the list's query. Give it the id, and
let it start a query of its own (one request per opened panel, for that todo only):

```tsx
// src/TodoPanel.tsx
import { startQuery } from './graphql';

/** One todo by id, a query of its own: its comments are fetched for this todo only. */
export function TodoPanel({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <p>{todo.text}: {todo.comments({ first: 5 }).map((comment) => comment.body).join(', ')}</p>;
}

// src/TodoPicker.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
import { TodoPanel } from './TodoPanel';

export function TodoPicker() {
  const [selectedId, setSelectedId] = useState<string>();
  const todos = startQuery().todos({ limit: 50 });
  return (
    <div>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>)}
      {/* Not <TodoPanel todo={todos.find(...)} />: the panel's fields would be fetched for all 50 todos. */}
      {selectedId && <TodoPanel id={selectedId} />}
    </div>
  );
}
```

## A mutation's response grows with a read elsewhere

With `mutationResults: 'shared'` (the default) a mutation selects what a query reads of an object it returns
where that leaves the query alone after it: a page that holds the todo by its id, not a list, which is asked again
anyway. A read added to such a page is then a field added to the mutation, and a new persisted id:

```
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + done   in the response: src/Page.tsx:5 reads Todo.done (mutationResults: 'shared')
  persisted id  54dfb0e75906 → abb70a4d1f63
```

That is usually what you want (the page shows the new value without asking again). `mutationResults: 'own'`
selects only what the caller reads; the queries are then asked again instead. A line `~ PageQuery is asked again
after it: ... (was patched)` means a query now reads something the result lacks: see `tactiql agents mutations`.
