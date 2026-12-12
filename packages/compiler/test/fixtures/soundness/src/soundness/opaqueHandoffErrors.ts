import { startQuery, type Todo } from '../graphql';

// Schema data handed to a function the compiler cannot see into, however it is handed (QA13 #9): through .call(),
// .apply() and Reflect.apply(), as a copy ({ ...todo }, a rest pattern's) or inside a literal. Typed Function: TACTIQL1007;
// typed any: TACTIQL1160. Each was silent, the callee's reads not fetched. Then QA13's controls, refused before too.
export function Reflected(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Reflect.apply(consumer, null, [todo])];
}

export function Called(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer.call(null, todo)];
}

export function Applied(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer.apply(null, [todo])];
}

export function ReflectedAny(consumer: any) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, Reflect.apply(consumer, null, [todo])];
}

export function Spread(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer({ ...todo })];
}

export function Rest(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  const { id, ...rest } = todo;
  return [id, consumer(rest)];
}

export function Held(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer({ item: todo })];
}

export function Member(consumer: { read: Function }) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer.read(todo)];
}

export function ArrayElement(consumers: Function[]) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumers[0]!(todo)];
}

export async function ResolvedConsumer(consumer: Promise<Function>) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, (await consumer)(todo)];
}

export function Queued(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  queueMicrotask(() => consumer(todo));
  return todo.id;
}

export function Cast(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer(todo as any)];
}

export function Satisfies(consumer: Function) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer(todo satisfies Todo)];
}

export function AnyCall(consumer: any) {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, consumer(todo)];
}
