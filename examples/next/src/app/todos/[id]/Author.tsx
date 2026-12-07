'use client';
import type { Todo } from '../../../graphql';

/** A client component given a snapshot by a server component: plain props, selected in the server's query. */
export function Author({ todo }: { todo: Todo }) {
  return (
    <p id="author">
      <img src={todo.author.avatar({ size: 32 })} alt="" width={16} height={16} /> by {todo.author.name}
    </p>
  );
}
