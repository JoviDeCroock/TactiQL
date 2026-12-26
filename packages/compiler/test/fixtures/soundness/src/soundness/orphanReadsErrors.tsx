import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { startQuery, type Todo } from '../graphql';

// Functions handed on in ways the compiler does not follow back to the data they are called with, orphRun's callers
// aside (methodCallbacks.ts): each reads what no query selects. A whole check says it at the function (TACTIQL1020).

// 1. A wrapper whose parameter list is a type parameter, called back through a rest parameter.
function orphWrap<A extends unknown[], R>(f: (...a: A) => R) {
  return (...a: A) => f(...a);
}
function orphDebounce<A extends unknown[]>(f: (...a: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...a: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => f(...a), ms);
  };
}
function orphPartialRight<Rest extends unknown[], B, O>(f: (...a: [...Rest, B]) => O, b: B) {
  return (...rest: Rest) => f(...rest, b);
}
function orphUseEvent<F extends (...a: never[]) => unknown>(f: F) {
  const latest = useRef(f);
  latest.current = f;
  return useCallback(((...a: Parameters<F>) => latest.current(...a)) as F, []);
}
export function OrphWrapHeld() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const summary = orphWrap((t: Todo) => t.text);
  return <>{summary(todo)}</>;
}
export function OrphWrapInline() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return <>{orphWrap((t: Todo) => t.author?.name)(todo)}</>;
}
export function OrphWrapMemo() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  const summary = useMemo(() => orphWrap((t: Todo) => String(t.done)), []);
  return <>{summary(todo)}</>;
}
export function OrphWrapMap() {
  const todos = startQuery().todos({ limit: 4 });
  const tags = orphWrap((t: Todo) => t.tags.join());
  return <>{todos.map((t) => <p key={t.id}>{tags(t)}</p>)}</>;
}
export function OrphDebounced() {
  const todo = startQuery().todos({ limit: 5 })[0]!;
  const [out, setOut] = useState('');
  const run = useMemo(() => orphDebounce((t: Todo) => setOut(t.text), 10), []);
  useEffect(() => run(todo), [run, todo]);
  return <>{out}</>;
}
export function OrphPartialRight() {
  const todo = startQuery().todos({ limit: 6 })[0]!;
  const label = orphPartialRight((t: Todo, sep: string) => t.text + sep, '!');
  return <>{label(todo)}</>;
}
export function OrphUseEvent() {
  const todos = startQuery().todos({ limit: 7 });
  const onPick = orphUseEvent((t: Todo) => alert(t.author?.name));
  return <>{todos.map((t) => <button key={t.id} onClick={() => onPick(t)} />)}</>;
}

// 2. An event emitter generic in its event map: handlers kept as unknown and called back from emit.
class OrphEmitter<E> {
  private handlers = new Map<keyof E, Set<unknown>>();
  on<K extends keyof E>(key: K, handler: (value: E[K]) => void) {
    if (!this.handlers.has(key)) this.handlers.set(key, new Set());
    this.handlers.get(key)!.add(handler);
    return () => void this.handlers.get(key)!.delete(handler);
  }
  emit<K extends keyof E>(key: K, value: E[K]) {
    this.handlers.get(key)?.forEach((handler) => (handler as (value: E[K]) => void)(value));
  }
}
const orphBus = new OrphEmitter<{ select: Todo }>();
function orphCreateBus<E extends Record<string, unknown[]>>() {
  const handlers: { [K in keyof E]?: ((...a: E[K]) => void)[] } = {};
  return {
    on<K extends keyof E>(key: K, handler: (...a: E[K]) => void) {
      (handlers[key] ??= []).push(handler);
    },
    emit<K extends keyof E>(key: K, ...a: E[K]) {
      handlers[key]?.forEach((handler) => handler(...a));
    },
  };
}
const orphFunctionalBus = orphCreateBus<{ select: [Todo] }>();
let orphLast = '';
orphFunctionalBus.on('select', (t) => {
  orphLast = t.text;
});
export function OrphEmitted() {
  const todo = startQuery().todos({ limit: 8 })[0]!;
  const [name, setName] = useState('');
  useEffect(() => orphBus.on('select', (t) => setName(t.author?.name ?? '')), []);
  return <button onClick={() => orphBus.emit('select', todo)}>{name}</button>;
}
export function OrphEmittedFunctional() {
  const todo = startQuery().todos({ limit: 9 })[0]!;
  useEffect(() => orphFunctionalBus.emit('select', todo), [todo]);
  return <>{orphLast}</>;
}

// 3. An object of callbacks handed to a generic function of the project, typed by its type parameter.
function orphFormatAll<V>(formats: { [key: string]: (value: V) => string }, value: V) {
  return Object.values(formats).map((format) => format(value));
}
function orphFormatterMap<V>(m: { [k: string]: (v: V) => string }) {
  return (k: string, v: V) => m[k]?.(v);
}
function orphPickFormat<K extends string, V>(m: Record<K, (v: V) => string>, k: K, v: V) {
  return m[k]?.(v);
}
function OrphCells<V>({ row, cells }: { row: V; cells: Record<string, (value: V) => ReactNode> }) {
  return <>{Object.entries(cells).map(([key, cell]) => <span key={key}>{cell(row)}</span>)}</>;
}
function orphRun<V>(config: { get(value: V): string }, value: V) {
  return config.get(value);
}
export function OrphFormatAll() {
  const todo = startQuery().todos({ limit: 10 })[0]!;
  return <>{orphFormatAll<Todo>({ name: (t) => t.author?.name ?? '', text: (t) => t.text }, todo)}</>;
}
export function OrphFormatterMap() {
  const todo = startQuery().todos({ limit: 11 })[0]!;
  const format = orphFormatterMap({ done: (t: Todo) => String(t.done) });
  return <>{format('done', todo)}</>;
}
export function OrphPickFormat() {
  const todo = startQuery().todos({ limit: 12 })[0]!;
  return <>{orphPickFormat({ tags: (t: Todo) => t.tags.join() }, 'tags', todo)}</>;
}
export function OrphCellsRendered() {
  const todo = startQuery().todos({ limit: 13 })[0]!;
  return <OrphCells row={todo} cells={{ name: (t) => t.author?.name }} />;
}
export function OrphMethodShorthand() {
  const todo = startQuery().todos({ limit: 14 })[0]!;
  return <>{orphRun<Todo>({ get(t) { return t.text; } }, todo)}</>;
}

// 4. The same hand-overs of functions also called by their name in another component: spread there, so they have a
// fragment some query includes, and lost where they are handed on, OrphMethodAlso aside. Said where they are handed on.
const orphText = (t: Todo) => t.text;
const orphAlert = (t: Todo) => {
  orphLast = t.author?.name ?? '';
};
const orphDone = (t: Todo) => String(t.done);
function orphTags(t: Todo) {
  return t.tags.join();
}
export function OrphDirect() {
  const todo = startQuery().todos({ limit: 20 })[0]!;
  orphAlert(todo);
  return <>{orphText(todo)}{orphDone(todo)}{orphTags(todo)}</>;
}
export function OrphWrapAlso() {
  const todo = startQuery().todos({ limit: 21 })[0]!;
  const text = orphWrap(orphText);
  return <>{text(todo)}</>;
}
export function OrphEmittedAlso() {
  const todo = startQuery().todos({ limit: 22 })[0]!;
  useEffect(() => orphBus.on('select', orphAlert), []);
  return <button onClick={() => orphBus.emit('select', todo)}>{orphLast}</button>;
}
export function OrphFormatAllAlso() {
  const todo = startQuery().todos({ limit: 23 })[0]!;
  return <>{orphFormatAll<Todo>({ done: orphDone }, todo)}</>;
}
export function OrphMethodAlso() {
  const todo = startQuery().todos({ limit: 24 })[0]!;
  return <>{orphRun<Todo>({ get: orphTags }, todo)}</>;
}
const orphTextHeld = orphWrap(orphText);
export function OrphWrapHeldAlso() {
  const todo = startQuery().todos({ limit: 25 })[0]!;
  return <>{orphTextHeld(todo)}</>;
}
