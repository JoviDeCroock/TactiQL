import { useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// An object holding a function that takes schema data, passed as a prop: what the function
// reads is followed where it is written, and a value the compiler cannot see into is an error.

interface Formatter<Row> {
  label: string;
  format: (row: Row) => string;
}

function makeFormatter(): Formatter<Todo> {
  return { label: 'Text', format: (row) => row.text };
}

function Show({ todo, formatter }: { todo: Todo; formatter: Formatter<Todo> }) {
  return formatter.format(todo);
}

/** `Formatter<Todo>` takes a todo and holds none: what a call returns is not data (was TACTIQL1001). */
export function Called() {
  const todo = startQuery().todo({ id: '2' })!;
  return <Show todo={todo} formatter={makeFormatter()} />;
}

/** Kept in state (typed any here): which function it holds is not known. */
export function Stateful() {
  const todo = startQuery().todo({ id: '1' })!;
  const [formatter] = useState(makeFormatter());
  return <Show todo={todo} formatter={formatter} />;
}
