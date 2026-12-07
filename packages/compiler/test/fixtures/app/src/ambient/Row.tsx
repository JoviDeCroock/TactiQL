import type { Todo } from '../graphql';
import { Comments, Note } from './Note';

// Passes the data on, and nothing else.
export function Row({ todo }: { todo: Todo }) {
  return (
    <li>
      <Note todo={todo} />
      <Comments todo={todo} />
    </li>
  );
}
