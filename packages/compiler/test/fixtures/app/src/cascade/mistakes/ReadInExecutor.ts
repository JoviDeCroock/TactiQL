import { startMutation } from '../../graphql';
export function ReadInExecutor() {
  const m = startMutation();
  return m.addTodo; // mistake
}
