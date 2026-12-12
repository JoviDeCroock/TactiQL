import { create } from 'zustand';
import { startQuery, type Todo } from '../graphql';

// The forms of the orchestrator's list: a state type with method syntax, updaters that add
// and filter, an action that takes a function, a selector at module level. One diagnostic, at add(...).
type State = {
  todos: readonly Todo[];
  add(todo: Todo): void;
  remove(id: string): void;
  update(fn: (todos: readonly Todo[]) => readonly Todo[]): void;
};

const useStore = create<State>()((set) => ({
  todos: [],
  add: (todo) => set((state) => ({ todos: [...state.todos, todo] })),
  remove: (id) => set((state) => ({ todos: state.todos.filter((t) => t.id !== id) })),
  update: (fn) => set((s) => ({ todos: fn(s.todos) })),
}));

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}

const selectTodos = (s: State) => s.todos;

export function List() {
  const todos = startQuery().todos({ limit: 3 });
  const add = useStore((s) => s.add);
  const update = useStore((s) => s.update);
  add(todos[0]!);
  update((all) => all.filter((todo) => todo.text !== ''));
  return <ul>{useStore(selectTodos).map((todo) => <Row todo={todo} />)}</ul>;
}
