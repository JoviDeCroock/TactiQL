import { signal } from '@preact/signals';
import { startQuery, type Todo } from '../graphql';

// Values every query computes for itself: read in the fragments, computed where the query starts.
export const size = signal(24);
export const Theme = createContext({ size: 32, comments: 1 });
const LIMITS = { comments: 3 as number };

function avatarOf(todo: Todo) {
  return todo.author?.avatar({ size: size.value });
}

function countOf(todo: Todo) {
  return todo.comments({ first: LIMITS.comments }).length;
}

function themed(todo: Todo) {
  const theme = useContext(Theme);
  return [todo.author?.avatar({ size: theme.size }), todo.comments({ first: theme.comments }).length];
}

export function Signal() {
  const todo = startQuery().todo({ id: '1' })!;
  return [avatarOf(todo), countOf(todo)];
}

export function Context() {
  const todo = startQuery().todo({ id: '1' })!;
  return themed(todo);
}

// A provider the compiler cannot see (code out of sight sets it) between the start and the read.
export function Nested(provide: (value: { size: number; comments: number }) => void) {
  const todo = startQuery().todo({ id: '1' })!;
  provide({ size: 99, comments: 1 });
  return themed(todo);
}
