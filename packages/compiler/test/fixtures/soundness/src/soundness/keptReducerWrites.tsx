import { useReducer, useRef, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// Each changes what the state or a ref holds in place, other than by a write the compiler follows: refused.
type RwListed = { list: Todo[]; picked?: Todo | null };
type RwPick = { type: 'pick'; todo: Todo };

function rwPattern({ list }: RwListed, action: RwPick): RwListed { list.push(action.todo); return { list }; }
export function RwDestructuredParam() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwPattern, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwRenamed(state: RwListed, action: RwPick): RwListed { const s = state; s.list.push(action.todo); return s; }
export function RwRenamedState() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwRenamed, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwBody(state: RwListed, action: RwPick): RwListed { const { list } = state; list.push(action.todo); return { list }; }
export function RwDestructuredBody() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwBody, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwAdd(list: Todo[], todo: Todo) { list.push(todo); }
function rwHelper(state: RwListed, action: RwPick): RwListed { rwAdd(state.list, action.todo); return { ...state }; }
export function RwHelperCall() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwHelper, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwAssign(state: RwListed, action: RwPick): RwListed { Object.assign(state, { picked: action.todo }); return state; }
export function RwAssigned() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwAssign, { list: [...todos], picked: todos[0] ?? null });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.picked?.text}</p>;
}

function rwFallback(state: RwListed, action: RwPick): RwListed { (state.list ?? []).push(action.todo); return { ...state }; }
export function RwFallbackList() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwFallback, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwKept(state: RwListed, action: RwPick): RwListed { return { list: [...state.list, action.todo] }; }
export function RwInComponent() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwKept, { list: [...todos] });
  return <p onClick={() => { s.list.push(other[0]!); dispatch({ type: 'pick', todo: todos[0]! }); }}>{s.list.map((t) => t.text)}</p>;
}

export function RwRefMember() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const ref = useRef<Todo[]>([...todos]);
  return <p onClick={() => { (ref.current ?? []).push(other[0]!); }}>{ref.current.map((t) => t.text)}</p>;
}

export function RwRefNested() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const ref = useRef<RwListed>({ list: [...todos] });
  return <p onClick={() => { ref.current.list.push(other[0]!); }}>{ref.current.list.map((t) => t.text)}</p>;
}

export function RwStateAlias() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [held, setHeld] = useState<Todo[]>([...todos]);
  const list = held;
  return <p onClick={() => { list.push(other[0]!); setHeld([...held]); }}>{held.map((t) => t.text)}</p>;
}

const rwCache: Todo[] = [];
function rwClosure(state: RwListed, action: RwPick): RwListed { rwCache.push(action.todo); return { list: rwCache }; }
export function RwClosedOver() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwClosure, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'pick', todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}

function rwPaired(state: RwListed, action: RwPick): RwListed { return { list: [...state.list, action.todo] }; }
export function RwTuple() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const pair = useReducer(rwPaired, { list: [...todos] });
  return <p onClick={() => pair[1]({ type: 'pick', todo: other[0]! })}>{pair[0].list.map((t) => t.text)}</p>;
}

type RwMove = { type: 'move'; list: Todo[]; todo: Todo };
function rwAction(state: RwListed, action: RwMove): RwListed { action.list.push(action.todo); return { list: [...action.list] }; }
export function RwActionChanged() {
  const todos = startQuery().todos({ limit: 3 });
  const other = startQuery().todos({ limit: 9 });
  const [s, dispatch] = useReducer(rwAction, { list: [...todos] });
  return <p onClick={() => dispatch({ type: 'move', list: s.list, todo: other[0]! })}>{s.list.map((t) => t.text)}</p>;
}
