import { useTodos } from './useTodos';

export function Indirect(props: { first: number }) {
  const load = useTodos;
  const todos = load(10);
  const direct = useTodos(5);
  return [todos[0]?.text, direct[0]?.comments({ first: props.first }).length];
}
