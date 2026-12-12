import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { startQuery } from '../graphql';

// The recipes of the kept* fixtures, each compiled: the fields they read are fetched.
export function Selected() {
  const todos = startQuery().todos({ limit: 3 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = todos.find((todo) => todo.id === selectedId);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => setSelectedId(todo.id)}>{todo.text}</button>)}
      {selected && <p>{selected.author?.name}</p>}
    </>
  );
}

export function Reorder() {
  const todos = startQuery().todos({ limit: 3 });
  const [order, setOrder] = useState(() => todos.map((todo) => todo.id));
  const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));
  return (
    <ul>
      {rows.map((todo) => <li key={todo.id}>{todo.done ? 'done' : ''}{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>reverse</button>
    </ul>
  );
}

interface Row { id: string; text: string }
const useRows = create<{ rows: Row[]; setRows: (rows: Row[]) => void }>()((set) => ({
  rows: [],
  setRows: (rows) => set({ rows }),
}));

export function RowLoader() {
  const todos = startQuery().todos({ limit: 3 });
  const setRows = useRows((state) => state.setRows);
  useEffect(() => setRows(todos.map((todo) => ({ id: todo.id, text: todo.text }))), [todos, setRows]);
  return null;
}

export function RowList() {
  const rows = useRows((state) => state.rows);
  return <ul>{rows.map((row) => <li key={row.id}>{row.text}</li>)}</ul>;
}

const usePicked = create<{ ids: string[]; pick: (id: string) => void }>()((set) => ({
  ids: [],
  pick: (id) => set((state) => ({ ids: [...state.ids, id] })),
}));

export function Picked() {
  const todos = startQuery().todos({ limit: 3 });
  const ids = usePicked((state) => state.ids);
  const pick = usePicked((state) => state.pick);
  return <ul>{todos.filter((todo) => ids.includes(todo.id)).map((todo) => <li key={todo.id} onClick={() => pick(todo.id)}>{todo.author?.name}</li>)}</ul>;
}
