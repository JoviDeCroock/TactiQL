import { get } from 'lodash';
import { startQuery } from '../graphql';

declare function sendUnbound(value: unknown): void;

// Schema data handed to a function of the project at a position of a type parameter that names no schema type, which
// hands it on where every field may be read: said, as where the parameter is typed Todo (TACTIQL1352, TACTIQL1351). Taken
// in a tuple, a Map or a Set of T, where the compiler does not follow it into the body: said (TACTIQL1007).
function spreadUnbound<T>(x: T) {
  sendUnbound({ ...x });
}
function spreadLooseUnbound<T extends { id: string }>(x: T) {
  sendUnbound({ ...x });
}
async function awaitedUnbound<T>(x: Promise<T>) {
  return JSON.stringify(await x);
}
function unboundPairName<T>(pair: readonly [T, number]) {
  return String(get(pair[0], 'author.name'));
}
function unboundMapNames<T>(byId: ReadonlyMap<string, T>) {
  return [...byId.values()].map((row) => String(get(row, 'author.name'))).join();
}
function unboundSetNames<T>(rows: ReadonlySet<T>) {
  return [...rows].map((row) => String(get(row, 'author.name'))).join();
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
export function UnboundPairSent() {
  return <p>{unboundPairName([startQuery().todos({ limit: 98 })[0]!, 1] as const)}</p>;
}
export function UnboundMapSent() {
  const todos = startQuery().todos({ limit: 99 });
  return <p>{unboundMapNames(new Map(todos.map((todo) => [todo.id, todo] as const)))}</p>;
}
export function UnboundSetSent() {
  return <p>{unboundSetNames(new Set(startQuery().todos({ limit: 100 })))}</p>;
}
