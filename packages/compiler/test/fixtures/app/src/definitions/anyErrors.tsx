import { connect, startQuery, type Client } from '../graphql';

// Schema data typed `any` (or cast to it): the reads after it are not followed (TACTIQL1160).
export function AnnotatedList() {
  const todos: any = startQuery().todos({ limit: 2 });
  return todos.map((todo: { text: string }) => todo.text).join(', ');
}

export async function AnnotatedPage(client: Client) {
  const page: any = await connect(client).query((query) => query.todos({ limit: 3 }));
  return page[0].text;
}

export function CallbackParameter() {
  const todos = startQuery().todos({ limit: 4 });
  return todos.map((todo: any) => todo.text).join(', ');
}

export function Cast() {
  const viewer = startQuery().viewer as any;
  return viewer.name;
}

function describe(todo: any) {
  return `${todo.text} (${todo.done})`;
}

export function Parameter() {
  const todos = startQuery().todos({ limit: 5 });
  return todos.map((todo) => describe(todo)).join(', ');
}

// Out of sight, typed any: a warning when nothing else reads it (TACTIQL1096), not TACTIQL1160.
export function Serialized() {
  const todos = startQuery().todos({ limit: 6 });
  return todos.map((todo) => JSON.stringify(todo)).join(', ');
}
