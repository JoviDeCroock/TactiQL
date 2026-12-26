'use client';
import type { Todo } from '../../graphql';

/** A client component that is its module's default export, named apart from it. */
function Badge({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}
export default Badge;
