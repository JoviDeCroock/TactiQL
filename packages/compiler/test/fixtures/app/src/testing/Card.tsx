import type { Todo } from '../graphql';

// What the tests below render: a field with arguments, and one without.
export function Card({ todo }: { todo: Todo }) {
  return <div>{todo.text}{todo.comments({ first: 2 }).map((comment) => comment.body)}</div>;
}

export function Title({ todo }: { todo: Todo }) {
  return <h1>{todo.text}</h1>;
}

export function Shell({ todo }: { todo: Todo }) {
  return <section><Card todo={todo} /></section>;
}
