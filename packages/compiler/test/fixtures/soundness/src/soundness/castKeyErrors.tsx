import { startQuery, type Todo } from '../graphql';

// Schema data cast through another type to a record, then read by a key the compiler cannot tell: a field of the data
// that was not fetched, and nothing said. Each is TACTIQL1013 at the read.
function castKeyCell(todo: Todo, key: string) {
  return String((todo as unknown as Record<string, unknown>)[key]);
}
export function CastKeyHelper({ keys }: { keys: string[] }) {
  const todos = startQuery().todos({ limit: 2 });
  return <div>{todos.map((todo) => <p key={todo.id}>{keys.map((key) => castKeyCell(todo, key)).join()}</p>)}</div>;
}
export function CastKeyInline({ k }: { k: string }) {
  const todo = startQuery().todo({ id: '1' });
  return <p>{todo && String((todo as unknown as Record<string, unknown>)[k])}</p>;
}
export function CastKeyConst({ k }: { k: string }) {
  const todo = startQuery().todo({ id: '1' });
  const record = todo as unknown as { [key: string]: string };
  return <p>{todo && record[k]}</p>;
}

// Fine: a key typed as the fields it can name is followed; a record of the items, made of the data, is no cast of it.
export function CastKeyTyped({ k }: { k: 'text' | 'done' }) {
  const todo = startQuery().todo({ id: '1' });
  return <p>{todo && String((todo as unknown as Record<string, unknown>)[k])}</p>;
}
export function CastKeyItems({ id }: { id: string }) {
  const todos = startQuery().todos({ limit: 2 });
  const byId: Record<string, unknown> = Object.fromEntries(todos.map((todo) => [todo.id, todo]));
  return <p>{(byId[id] as Todo | undefined)?.author?.name}</p>;
}
