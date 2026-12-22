import { useReducer, type Dispatch } from 'react';
import { startQuery, type Todo } from '../graphql';

type Picked = { picked: Todo | null };
type Pick = { type: 'pick'; todo: Todo };
const pickReducer = (state: Picked, action: Pick): Picked => (state.picked?.id === action.todo.id ? state : { picked: action.todo });

function PickButtons({ todos, dispatch }: { todos: readonly Todo[]; dispatch: Dispatch<Pick> }) {
  return <>{todos.map((todo) => <button key={todo.id} onClick={() => dispatch({ type: 'pick', todo })}>{todo.id}</button>)}</>;
}

// dispatch is handed to a child: what it is given there is out of sight here.
export function ReducerHandedOn() {
  const todos = startQuery().todos({ limit: 3 });
  const [handed, dispatch] = useReducer(pickReducer, { picked: null });
  return (
    <>
      <PickButtons todos={todos} dispatch={dispatch} />
      <p>{handed.picked?.text}</p>
    </>
  );
}

export function exportedReducer(state: Picked, action: Pick): Picked {
  return { picked: action.todo ?? state.picked };
}

// An exported reducer: another module may call it with actions of its own.
export function ReducerExported() {
  const todos = startQuery().todos({ limit: 3 });
  const [exported, dispatch] = useReducer(exportedReducer, { picked: null });
  return <p onClick={() => todos[0] && dispatch({ type: 'pick', todo: todos[0] })}>{exported.picked?.text}</p>;
}

// An action of data the compiler cannot trace.
function parsedReducer(state: Picked, action: { type: 'parsed'; text: string }): Picked {
  return { picked: JSON.parse(action.text) as Todo };
}

export function ReducerParsed({ text }: { text: string }) {
  const todos = startQuery().todos({ limit: 3 });
  const [parsed, dispatch] = useReducer(parsedReducer, { picked: todos[0] ?? null });
  return <p onClick={() => dispatch({ type: 'parsed', text })}>{parsed.picked?.text}</p>;
}

// A reducer that changes its state in place, here under another name: what it puts in is out of sight.
type Listed = { list: Todo[] };
function aliasingReducer(state: Listed, action: Pick): Listed {
  const list = state.list;
  list.push(action.todo);
  return { list };
}

export function ReducerInPlace() {
  const todos = startQuery().todos({ limit: 3 });
  const [listed, dispatch] = useReducer(aliasingReducer, { list: [...todos] });
  return <p onClick={() => todos[0] && dispatch({ type: 'pick', todo: todos[0] })}>{listed.list.map((todo) => todo.text)}</p>;
}

// An init function: what it makes of its argument is not followed.
const pickFirst = (todos: readonly Todo[]): Picked => ({ picked: todos[0] ?? null });
const initReducer = (state: Picked, action: Pick): Picked => ({ picked: action.todo ?? state.picked });

export function ReducerInit() {
  const todos = startQuery().todos({ limit: 3 });
  const [initial] = useReducer(initReducer, todos, pickFirst);
  return <p>{initial.picked?.text}</p>;
}
