import { connect, startQuery, type Client, type Todo } from '../graphql';
import { someTodos } from './defined';

/** A row handed a todo: it asks for more of it, by its key, in a request of its own. */
export function DefinedRow({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <li>{todo.text} by {more.author.name}</li>;
}

/** The list comes from a definition: a request per row all the same (TACTIQL1349). */
export async function DefinedPage({ client }: { client: Client }) {
  const todos = await connect(client).fetch(someTodos);
  return <ul>{todos.map((todo) => <DefinedRow key={todo.id} todo={todo} />)}</ul>;
}

/** The same definition, its rows behind a guard: a row asks only when it shows it (no note). */
export async function GuardedPage({ client, open }: { client: Client; open: boolean }) {
  const todos = await connect(client).fetch(someTodos);
  return <ul>{todos.map((todo) => open && <DefinedRow key={todo.id} todo={todo} />)}</ul>;
}
