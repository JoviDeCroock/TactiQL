import { startQuery, type Todo } from '../graphql';

// formatters.tsx's `Called`, as plain calls the soundness run executes: `Formatter<Todo>`
// takes a todo and holds none, and what its function reads is selected where it is written.
interface Formatter<Row> {
  label: string;
  format: (row: Row) => string;
}

function makeFormatter(): Formatter<Todo> {
  return { label: 'Text', format: (row) => row.text };
}

function show({ todo, formatter }: { todo: Todo; formatter: Formatter<Todo> }) {
  return formatter.format(todo);
}

export function Called() {
  const todo = startQuery().todo({ id: '2' })!;
  return show({ todo, formatter: makeFormatter() });
}
