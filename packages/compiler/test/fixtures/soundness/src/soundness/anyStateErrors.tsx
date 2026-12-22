import { useEffect, useReducer, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// A state of this component typed with any where the data it is given goes: what is read of it is read untyped, so a
// field read through it would not be fetched. Each is TACTIQL1160 with the state's type to write; each was silent.
export function AnyStatePicked() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<any>(null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setPicked(todo)}>{todo.text}</button>)}{picked?.author?.name}</div>;
}
export function AnyStateCast() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState(null as any);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setPicked(todo)}>{todo.text}</button>)}{picked?.author?.name}</div>;
}
export function AnyStateList() {
  const todos = startQuery().todos({ limit: 2 });
  const [list, setList] = useState<any[]>([]);
  return <div><button onClick={() => setList([...todos])}>all</button>{list.map((todo) => <p key={todo.id}>{todo.author?.name}</p>)}</div>;
}
export function AnyStateRecord() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<Record<string, any> | null>(null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setPicked(todo)}>{todo.text}</button>)}{picked?.author?.name}</div>;
}
export function AnyStateUpdater() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<any>(null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setPicked(() => todo)}>{todo.text}</button>)}{picked?.author?.name}</div>;
}
export function AnyStateFound() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<any>();
  useEffect(() => { setPicked(todos.find((todo) => todo.done)); }, [todos]);
  return <p>{picked?.author?.name}</p>;
}
export function AnyStateIndexed() {
  const todos = startQuery().todos({ limit: 2 });
  const [byId, setById] = useState<Record<string, any>>({});
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setById((all) => ({ ...all, [todo.id]: todo }))}>{todo.text}</button>)}{Object.values(byId).map((todo) => <p key={todo.id}>{todo.author?.name}</p>)}</div>;
}
export function AnyStateReducer() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, dispatch] = useReducer((_: any, next: any) => next, null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => dispatch(todo)}>{todo.text}</button>)}{picked?.author?.name}</div>;
}
export function AnyStateForEach() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<any>(null);
  useEffect(() => { todos.slice(0, 1).forEach(setPicked); }, [todos]);
  return <p>{picked?.author?.name}</p>;
}
// A function type of the project with a parameter typed any: that parameter is where to write the type.
function AnyStatePickRow({ todo, onPick }: { todo: Todo; onPick: (picked: any) => void }) {
  return <button onClick={() => onPick(todo)}>{todo.text}</button>;
}
export function AnyStateRows() {
  const todos = startQuery().todos({ limit: 2 });
  return <div>{todos.map((todo) => <AnyStatePickRow key={todo.id} todo={todo} onPick={(picked) => console.log(picked.author?.name)} />)}</div>;
}

// Fine: a state typed any given no schema data (a field's value, a plain object of fields).
export function AnyStateScalar() {
  const todos = startQuery().todos({ limit: 2 });
  const [query, setQuery] = useState<any>('');
  return <div>{query}{todos.map((todo) => <p key={todo.id} onClick={() => setQuery(todo.text)}>{todo.text}</p>)}</div>;
}
export function AnyStatePlain() {
  const todos = startQuery().todos({ limit: 2 });
  const [picked, setPicked] = useState<any>(null);
  return <div>{todos.map((todo) => <button key={todo.id} onClick={() => setPicked({ id: todo.id, text: todo.text })}>{todo.text}</button>)}{picked?.text}</div>;
}
