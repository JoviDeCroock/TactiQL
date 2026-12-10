import { startMutation, useAction, type Todo } from '../graphql';

// The action chosenAction.ts calls through a function chosen by ?:.
export function useRename() {
  const mutation = startMutation();
  const [rename] = useAction(async (todo: Todo, text: string) => mutation.updateTodo({ input: { id: todo.id, text: text + todo.tags.length } }));
  return rename;
}
