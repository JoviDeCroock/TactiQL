import { type ReadonlySignal } from '@preact/signals';
import type { Todo } from './graphql';
import { current } from './queries';

// The data signal handed down through a context of the project.
const TodoSignal = createContext<ReadonlySignal<Todo | null | undefined> | null>(null);

function Tags() {
  const todo = useContext(TodoSignal);
  return <p>{todo?.value?.comments({ first: 4 }).length}</p>;
}
export function Provided() {
  return <TodoSignal.Provider value={current.data}><Tags /></TodoSignal.Provider>;
}
