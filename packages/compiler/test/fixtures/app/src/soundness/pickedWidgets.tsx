import type { Todo } from '../graphql';

// Two components that read different fields, and the ways another module picks one.
export function TextWidget({ todo }: { todo: Todo }) {
  return <b>{todo.text}</b>;
}
export function DoneWidget({ todo }: { todo: Todo }) {
  return <i>{String(todo.done)}</i>;
}
export const widgets = { text: TextWidget, done: DoneWidget };
export function pickWidget(kind: 'text' | 'done') {
  return kind === 'done' ? DoneWidget : TextWidget;
}
