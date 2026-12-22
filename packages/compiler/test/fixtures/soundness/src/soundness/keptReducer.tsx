import { useReducer } from 'react';
import { startQuery, type Todo } from '../graphql';

type State = { picked: Todo | null; seen: readonly Todo[] };
type Action = { type: 'pick'; todo: Todo } | { type: 'clear' };
function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'pick': return { picked: action.todo, seen: [...state.seen, action.todo] };
    case 'clear': return { ...state, picked: null };
  }
}

export function ReducerPicked({ show }: { show: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const [state, dispatch] = useReducer(reducer, { picked: null, seen: [] });
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => dispatch({ type: 'pick', todo })}>{todo.text}</button>)}
      <p>{show && state.picked?.author?.name}</p>
      <p>{state.seen.map((todo) => todo.done)}</p>
    </>
  );
}

export function ReducerInline() {
  const todos = startQuery().todos({ limit: 3 });
  const [picked, pick] = useReducer((previous: Todo | null, next: Todo | null) => next ?? previous, null);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => pick(todo)}>{todo.text}</button>)}
      <p>{picked?.comments({ first: 2 }).length}</p>
    </>
  );
}

// Set back to a constant, or returned as it was; a copy of a list changed before it is returned.
const resetState: State = { picked: null, seen: [] };
function resettable(state: State, action: Action | { type: 'reset' }): State {
  switch (action.type) {
    case 'pick': {
      const seen = [...state.seen];
      seen.push(action.todo);
      return { ...state, picked: action.todo, seen };
    }
    case 'reset': return resetState;
    default: return state;
  }
}

export function ReducerReset() {
  const todos = startQuery().todos({ limit: 4 });
  const [state, dispatch] = useReducer(resettable, resetState);
  return (
    <>
      {todos.map((todo) => <button key={todo.id} onClick={() => dispatch({ type: 'pick', todo })}>{todo.text}</button>)}
      <button onClick={() => dispatch({ type: 'reset' })}>reset</button>
      <p>{state.picked?.tags.join(", ")}</p>
      <p>{state.seen.map((todo) => todo.note({ locale: "nl" }))}</p>
    </>
  );
}
