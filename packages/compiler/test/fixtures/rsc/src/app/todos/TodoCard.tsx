import type { Todo } from '../../graphql';
import Badge from './Badge';
import { Status } from './Status';

/** A server component: what it reads of its prop is selected where the prop was fetched. */
export function TodoCard({ todo }: { todo: Todo }) {
  return (
    <article>
      <h1>{todo.text}</h1>
      <Badge todo={todo} />
      <Status todo={todo} />
    </article>
  );
}
