import { startQuery } from './graphql';

// Structurally typed parameters read by destructuring: `tactiql why` on each binding
// leads to the call sites that select the field.
function Row({ name }: { name: string }) {
  return <b>{name}</b>;
}

function Nested({ author: { name: who } }: { author: { name: string } }) {
  return <i>{who}</i>;
}

function first([{ text }]: readonly { text: string }[]) {
  return text;
}

export function Destructured() {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  return todo?.author && [<Row {...todo.author} />, <Nested author={todo.author} />, first(q.todos({ limit: 1 }))];
}
