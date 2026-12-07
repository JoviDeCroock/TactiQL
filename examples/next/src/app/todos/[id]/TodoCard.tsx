import type { Todo } from '../../../graphql';
import { Author } from './Author';

/** A server component: what it reads of the todo, and what Author reads, is in the page's query. */
export function TodoCard({ todo }: { todo: Todo }) {
  return (
    <article>
      <h1 id="title">{todo.text}</h1>
      <Author todo={todo} />
    </article>
  );
}
