import { forwardRef, memo } from 'react';
import type { Todo } from '../graphql';

// Components lazyParents.tsx loads by name, made by memo() and forwardRef() too.
export function LazyDone({ todo }: { todo: Todo }) {
  return <i>{String(todo.done)}</i>;
}
export const LazyAuthor = memo(function LazyAuthor({ todo }: { todo: Todo }) {
  return <b>{todo.author?.name ?? 'nobody'}</b>;
});
export const LazyRef = forwardRef((props: { todo: Todo }, ref: unknown) => <u>{props.todo.author?.name ?? String(ref)}</u>);
// A prop that is a field's argument.
export function LazyAvatar({ todo, size }: { todo: Todo; size: number }) {
  return <span>{todo.author?.avatar({ size }) ?? 'none'}</span>;
}
