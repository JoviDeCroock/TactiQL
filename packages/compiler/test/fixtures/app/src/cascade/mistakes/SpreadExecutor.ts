import { startMutation } from '../../graphql';
export function SpreadExecutor() {
  const m = startMutation();
  return m.addTodo(...([{ text: 'x' }] as const)); // mistake
}
