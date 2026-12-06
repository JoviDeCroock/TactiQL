import type { Todo } from './graphql';

// Slots read off a props object instead of destructured; `size` is required.
export function ArgProps(props: { todo: Todo; size: number; withAvatar: boolean }) {
  return <span>{props.withAvatar && props.todo.author?.avatar({ size: props.size })}</span>;
}
