import { useReducer, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// A wizard: its first step holds no data, and the next one the todo picked.
type Step = { step: 1 } | { step: 2; todo: Todo };
export function HeldWizard({ show }: { show: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const [at, setAt] = useState<Step>({ step: 1 });
  if (at.step === 1) return <>{todos.map((todo) => <button key={todo.id} onClick={() => setAt({ step: 2, todo })}>{todo.id}</button>)}</>;
  return <p>{show && at.todo.author?.name}</p>;
}

// Nothing in it, a member that is null, a list that grows from itself, and a module's constant.
export function HeldEmpty() {
  const todos = startQuery().todos({ limit: 3 });
  const [modal, setModal] = useState<{ todo?: Todo }>({});
  return <p onClick={() => setModal({ todo: todos[1]! })}>{modal.todo?.text}</p>;
}
export function HeldNull() {
  const todos = startQuery().todos({ limit: 3 });
  const [modal, setModal] = useState({ open: false, todo: null as Todo | null });
  return <p onClick={() => setModal((before) => ({ ...before, open: true, todo: todos[1]! }))}>{String(modal.todo?.done)}</p>;
}
export function HeldPicked() {
  const todos = startQuery().todos({ limit: 3 });
  const [state, setState] = useState<{ picked: readonly Todo[] }>({ picked: [] });
  return <p onClick={() => setState({ picked: [...state.picked, todos[1]!] })}>{state.picked.map((todo) => todo.tags.join())}</p>;
}
const closed: { open: boolean; todo?: Todo } = { open: false };
export function HeldConst() {
  const todos = startQuery().todos({ limit: 3 });
  const [{ todo, open }, setModal] = useState(closed);
  return <p onClick={() => setModal({ open: true, todo: todos[0]! })}>{open && todo?.comments({ first: 2 }).length}</p>;
}

// The first value holds data in a member, handed to `useState` and `useReducer`.
export function HeldFirst() {
  const todos = startQuery().todos({ limit: 3 });
  const [state, setState] = useState({ index: 0, todo: todos[0] });
  return <p onClick={() => setState({ index: 1, todo: todos[1] })}>{state.index}{state.todo?.text}</p>;
}
export function HeldReduced() {
  const todos = startQuery().todos({ limit: 3 });
  const [state, dispatch] = useReducer((_: { todo: Todo | undefined }, todo: Todo) => ({ todo }), { todo: todos[0] });
  return <p onClick={() => dispatch(todos[1]!)}>{state.todo?.text}</p>;
}

// A form whose state is a copy of the todo: what the form shows is fetched, not every field the copy could have.
export function HeldForm({ todo }: { todo: Todo }) {
  const [form, setForm] = useState({ ...todo });
  return <input value={form.text} onChange={(event) => setForm({ ...form, text: event.target.value })} />;
}
export function HeldFormPage() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <HeldForm todo={todo} />;
}
