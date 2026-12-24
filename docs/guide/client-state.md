# Client state

Keep state that is not on the server, such as a selection or an unsaved draft, in React state, a
context or a signal. TactiQL's cache holds server data only. There are no client-only fields and no
local resolvers.

## State next to the data

The pattern is the same each time: store ids, not objects, and combine them with the query's data
where a component reads both.

### Selection

Keep the selected ids in a `Set`:

```tsx
// src/SelectTodos.tsx
import { useState } from 'react';
import { startMutation, startQuery } from './graphql';

export function SelectTodos() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 20 });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const flip = (id: string) =>
    setSelected((ids) => (ids.has(id) ? new Set([...ids].filter((each) => each !== id)) : new Set([...ids, id])));
  const markDone = () =>
    mutation.markDone(
      { ids: [...selected] },
      { optimistic: [...selected].map((id) => ({ __typename: 'Todo' as const, id, status: 'DONE' as const })) },
    );
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <input type="checkbox" checked={selected.has(todo.id)} onChange={() => flip(todo.id)} /> {todo.text}
        </li>
      ))}
      <li>
        <button disabled={!selected.size} onClick={markDone}>
          Mark {selected.size} done
        </button>
      </li>
    </ul>
  );
}
```

If a todo leaves the list, its id stays in the set. Where that matters, use
`todos.filter((todo) => selected.has(todo.id))`. To share the selection between components, put the
set in a context or a signal.

### Drafts

Keep unsaved edits by id. Show the draft if there is one, and the server's value otherwise. A
refetch then never overwrites what someone is typing.

```ts
// src/drafts.ts
import { useSyncExternalStore } from 'react';
import type { Todo } from './graphql';

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

export const draftOf = (id: string) => drafts.get(id);

export function setDraft(id: string, text: string | undefined): void {
  if (text === undefined) drafts.delete(id);
  else drafts.set(id, text);
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The draft while there is one, else the server's text. Its parameter's reads are its fragment. */
export function useDraftText(todo: Pick<Todo, 'id' | 'text'>): string {
  useSyncExternalStore(subscribe, () => version);
  return drafts.get(todo.id) ?? todo.text;
}
```

Save it with a mutation. `renameTodo` stands for the one your API has:

```tsx
// src/TodoEditor.tsx
import { startMutation, type Todo } from './graphql';
import { draftOf, setDraft, useDraftText } from './drafts';

export function TodoEditor({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const text = useDraftText(todo);
  const save = async () => {
    await mutation.renameTodo({ id: todo.id, text }, { optimistic: { todo: { id: todo.id, text } } });
    // Keep what was typed while the request ran.
    if (draftOf(todo.id) === text) setDraft(todo.id, undefined);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input value={text} onChange={(event) => setDraft(todo.id, event.target.value)} />
      <button>Save</button>
    </form>
  );
}
```

`useDraftText` is typed by the fields it reads, `Pick<Todo, 'id' | 'text'>`. Every query whose data
reaches it selects them.

### Computed values

Write a function of the data. As with a component, the fields it reads are selected:

```ts
// src/stats.ts
import type { Todo } from './graphql';

/** The share of todos done, 0 to 1. */
export function progress(todos: readonly Pick<Todo, 'status'>[]): number {
  return todos.length ? todos.filter((todo) => todo.status === 'DONE').length / todos.length : 1;
}
```

```tsx
// src/Progress.tsx
import { useMemo } from 'react';
import { startQuery } from './graphql';
import { progress } from './stats';

export function Progress() {
  const query = startQuery();
  const todos = query.todos({ limit: 50 });
  const done = useMemo(() => progress(todos), [todos]);
  return <progress value={done} />;
}
```

With [queries as signals](signals.md), use `computed()` instead of `useMemo`.

### Rows that are not saved yet

Keep them as plain objects in state. A component typed with `Pick<Todo, …>` renders both saved and
unsaved rows. To save one, send the mutation with [`insert`](lists.md#remove-and-insert),
which shows the row in the server's list right away.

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
  // Typed but not sent: the app's own objects, with ids of their own.
  const [unsent, setUnsent] = useState<readonly Line[]>([]);
  const add = (text: string) => setUnsent((lines) => [...lines, { id: temporaryId(), text }]);
  const send = async (line: Line) => {
    setUnsent((lines) => lines.filter((each) => each.id !== line.id));
    try {
      await mutation.addTodo({ text: line.text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text: line.text } } });
    } catch {
      setUnsent((lines) => [...lines, line]); // it failed: the line is unsent again
    }
  };
  return (
    <ul>
      {todos.map((todo) => (
        <li key={todo.id}>
          <LineText line={todo} />
        </li>
      ))}
      {unsent.map((line) => (
        <li key={line.id}>
          <LineText line={line} /> <button onClick={() => send(line)}>Send</button>
        </li>
      ))}
      <li>
        <button onClick={() => add('Another one')}>Add a line</button>
      </li>
    </ul>
  );
}
```

---

Next: [Lists and pagination](pagination.md) · [All guides](README.md)
