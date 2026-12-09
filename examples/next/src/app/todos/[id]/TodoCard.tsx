import type { Todo } from '../../../graphql';
import { Author } from './Author';
import { Avatar } from './Avatar';

/**
 * A server component: what it reads of the todo, and what Author and Avatar read, is in the
 * page's query. Avatar, a client component, is rendered at two sizes on the author: the second
 * site reads under a key of its own, which crosses to the client component as a prop.
 */
export function TodoCard({ todo }: { todo: Todo }) {
  return (
    <article>
      <h1 id="title">{todo.text}</h1>
      <Author todo={todo} />
      <p id="author-sizes"><Avatar user={todo.author} size={64} /><Avatar user={todo.author} size={24} /></p>
    </article>
  );
}
