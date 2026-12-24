import { startMutation, startQuery, useAction, type Todo } from './graphql';

// Ways of keeping run the compiler does not follow back to useAction(): each call with the todo is an error.
export function Memoized() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const again = useMemo(() => remove, [remove]);
  return startQuery().todos({ limit: 2 }).map((todo) => <button onClick={() => again(todo)}>{todo.text}</button>);
}

export function InRef() {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const ref = useRef(remove);
  return startQuery().todos({ limit: 2 }).map((todo) => <button onClick={() => ref.current(todo)}>{todo.text}</button>);
}
