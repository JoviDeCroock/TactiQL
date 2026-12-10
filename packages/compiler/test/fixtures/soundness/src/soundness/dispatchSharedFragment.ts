import type { Todo } from '../graphql';
import type { Painter } from './dispatchShared';

// The same member on the same type, in a fragment: its analysis takes the answer dispatchSharedQuery.ts's computed.
export function PaintTodo({ painter, todo }: { painter: Painter; todo: Todo }) {
  return painter.paintOnce(todo);
}
