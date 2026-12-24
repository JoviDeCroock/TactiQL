import { useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// A member that holds data the compiler cannot trace: written in the call, named in it, in a const, over a copy.
export function LostMember({ raw }: { raw: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [modal, setModal] = useState<{ todo?: Todo }>({});
  return <p onClick={() => { setModal({ todo: todos[0]! }); setModal({ todo: JSON.parse(raw) as Todo }); }}>{modal.todo?.text}</p>;
}
export function LostNamed({ raw }: { raw: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [modal, setModal] = useState<{ todo?: Todo }>({});
  const todo = JSON.parse(raw) as Todo;
  return <p onClick={() => { setModal({ todo: todos[0]! }); setModal({ todo }); }}>{modal.todo?.text}</p>;
}
export function LostConst({ raw }: { raw: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [modal, setModal] = useState<{ todo?: Todo }>({});
  const next = { todo: JSON.parse(raw) as Todo };
  return <p onClick={() => { setModal({ todo: todos[0]! }); setModal(next); }}>{modal.todo?.text}</p>;
}
export function LostOver({ raw }: { raw: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [form, setForm] = useState({ ...todos[0]!, editing: false });
  return <p onClick={() => setForm({ ...todos[1]!, editing: true, author: JSON.parse(raw) as Todo['author'] })}>{form.author?.name}</p>;
}
// Changed in place.
export function LostWritten() {
  const todos = startQuery().todos({ limit: 3 });
  const [modal] = useState<{ todo?: Todo }>({});
  return <p onClick={() => { modal.todo = todos[0]; }}>{modal.todo?.text}</p>;
}
