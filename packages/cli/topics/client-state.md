# tactiql agents client-state: selection, drafts, computed values, objects not saved yet

There is no client state in the cache: no client-only fields, local resolvers or store writes. Keep the app's
state in React state, a context or a signal, keyed by the data's ids, and combine the two where a component reads
both. Do not copy query data into state: it stops following the cache.

## Selection per item

```tsx
// src/SelectTodos.tsx
import { useState } from 'react';
import { startQuery } from './graphql';

export function SelectTodos() {
  const todos = startQuery().todos({ limit: 20 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const flip = (id: string) =>
    setSelected((ids) => (ids.has(id) ? new Set([...ids].filter((each) => each !== id)) : new Set([...ids, id])));
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <input type="checkbox" checked={selected.has(todo.id)} onChange={() => flip(todo.id)} /> {todo.text}
        </li>
      ))}
    </ul>
  );
}
```

Ids, not objects: the data stays the cache's. Shared by several components, the set goes in a context or a signal.

## Drafts

```tsx
// src/TodoEditor.tsx
import { useState } from 'react';
import { startMutation, type Todo } from './graphql';

/** The draft while there is one, else the server's text: its parameter's reads are its fragment. */
export function draftText(drafts: ReadonlyMap<string, string>, todo: Pick<Todo, 'id' | 'text'>): string {
  return drafts.get(todo.id) ?? todo.text;
}

export function TodoEditor({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const text = draftText(drafts, todo);
  const save = async () => {
    await mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
    setDrafts((all) => new Map([...all].filter(([id]) => id !== todo.id)));
  };
  return (
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <input value={text} onChange={(event) => setDrafts((all) => new Map(all).set(todo.id, event.target.value))} />
    </form>
  );
}
```

A Map by id beside the data; the server's value shows again once the draft is dropped. Drafts that outlive the
component go in a module store (`useSyncExternalStore`) or a signal, read the same way: "Client state" in the TactiQL guide (https://github.com/JoviDeCroock/TactiQL/blob/main/docs/guide/mutations.md#client-state).

## Computed values

```tsx
// src/Progress.tsx
import { useMemo } from 'react';
import { startQuery, type Todo } from './graphql';

/** A function of the data, typed by what it reads: its parameter's reads are selected like a fragment's. */
export function progress(todos: readonly Pick<Todo, 'status'>[]): number {
  return todos.length ? todos.filter((todo) => todo.status === 'DONE').length / todos.length : 1;
}

export function Progress() {
  const todos = startQuery().todos({ limit: 50 });
  const done = useMemo(() => progress(todos), [todos]);
  return <progress value={done} />;
}
```

Not a client field: a function. With signals, `computed(() => progress(live.data.value.todos))`.

## Objects not saved yet

```tsx
// src/Checklist.tsx
import { useState } from 'react';
import { startMutation, startQuery, temporaryId, type Todo } from './graphql';

type Line = Pick<Todo, 'id' | 'text'>;

function LineText({ line }: { line: Line }) {
  return <span>{line.text}</span>;
}

export function Checklist() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 10 });
  const [unsent, setUnsent] = useState<readonly Line[]>([]);
  const send = (line: Line) => {
    setUnsent((lines) => lines.filter((each) => each.id !== line.id));
    return mutation.addTodo({ text: line.text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: line.text } } });
  };
  return (
    <ul>
      {todos.map((todo) => <li key={todo.id}><LineText line={todo} /></li>)}
      {unsent.map((line) => <li key={line.id}><LineText line={line} /> <button onClick={() => send(line)}>Send</button></li>)}
      <li><button onClick={() => setUnsent((lines) => [...lines, { id: temporaryId(), text: 'New' }])}>Add</button></li>
    </ul>
  );
}
```

Plain objects shaped like the data; a component typed `Pick<Todo, …>` takes both. One that will be saved goes
in with `insert` (`tactiql agents mutations`): it shows in the server's list until the server's object replaces it.
Counts and totals the mutation does not return: `patch` on the call, not state.
