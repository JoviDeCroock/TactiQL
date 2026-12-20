import { startQuery } from '../graphql';

declare function sendUnbound(value: unknown): void;

// Schema data handed to a function of the project at a position of a type parameter that names no schema type, which
// hands it on where every field may be read: said, as where the parameter is typed Todo (TACTIQL1352, TACTIQL1351).
function spreadUnbound<T>(x: T) {
  sendUnbound({ ...x });
}
function spreadLooseUnbound<T extends { id: string }>(x: T) {
  sendUnbound({ ...x });
}
async function awaitedUnbound<T>(x: Promise<T>) {
  return JSON.stringify(await x);
}

export function UnboundSpreadSent() {
  const todo = startQuery().todos({ limit: 91 })[0]!;
  spreadUnbound(todo);
  return <p>{todo.text}</p>;
}
export function UnboundLooseSpreadSent() {
  const todo = startQuery().todos({ limit: 92 })[0]!;
  spreadLooseUnbound(todo);
  return <p>{todo.text}</p>;
}
export function UnboundAwaited() {
  const todo = startQuery().todos({ limit: 93 })[0]!;
  void awaitedUnbound(Promise.resolve(todo));
  return <p>{todo.text}</p>;
}
