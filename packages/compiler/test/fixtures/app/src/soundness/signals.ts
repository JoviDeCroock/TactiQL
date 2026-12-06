import type { Signal } from '@preact/signals';
import { startQuery } from '../graphql';

// Signals are state: `value` and `peek()` are known when the query starts.
export function Peeked(limit: Signal<number>, show: Signal<boolean>) {
  const q = startQuery();
  const todos = q.todos({ limit: limit.peek() });
  return [todos.map((todo) => todo.text), show.value ? q.viewer?.name : null];
}

// A write in an effect runs after rendering: the read gets what the query started with.
const effects: (() => void)[] = [];
function useEffect(effect: () => void): void {
  effects.push(effect);
}

export function Effect(first: Signal<number>) {
  const q = startQuery();
  useEffect(() => {
    first.value = 5;
  });
  return [q.todo({ id: '1' })!.comments({ first: first.value }).length, effects.length];
}
