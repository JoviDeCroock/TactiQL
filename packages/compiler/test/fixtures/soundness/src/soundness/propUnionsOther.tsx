import type { Todo } from '../graphql';

// A component of another module whose props are a union: the module that renders it spreads its fragment (propUnions.tsx).
export type PuOtherProps = { todo: Todo; kind: 'text'; prefix: string } | { todo: Todo; kind: 'author' };
export function PuOther(props: PuOtherProps) {
  return <i>{props.kind === 'text' ? props.prefix + props.todo.text : props.todo.author?.name}</i>;
}
