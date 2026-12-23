import { useEffect, useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// Handlers typed by the plain values they read, handed to a place that calls them with schema data the compiler does
// not follow there: read as that data, their reads are said where they are handed on (TACTIQL1020), not lost to the
// plain type. (Typed `Todo`, the same handlers are said the same way.)
class StructBus<E> {
  private handlers = new Map<keyof E, Set<unknown>>();
  on<K extends keyof E>(key: K, handler: (value: E[K]) => void) {
    if (!this.handlers.has(key)) this.handlers.set(key, new Set());
    this.handlers.get(key)!.add(handler);
  }
  emit<K extends keyof E>(key: K, value: E[K]) {
    this.handlers.get(key)?.forEach((handler) => (handler as (value: E[K]) => void)(value));
  }
}
const structBus = new StructBus<{ pick: Todo }>();
interface StructOwned { author: { id: string } | null }
let structLast = '';
structBus.on('pick', (t: { text: string }) => { structLast = t.text; });
structBus.on('pick', (t: StructOwned) => { structLast = t.author?.id ?? ''; });
structBus.on('pick', (t: Pick<Todo, 'id'> & { done: boolean }) => { structLast = String(t.done); });
type StructOn<T> = (value: T) => void;
const structOnTags: StructOn<{ tags: readonly string[] }> = (t) => { structLast = t.tags.join(); };
structBus.on('pick', structOnTags);
function structOnAuthor(t: { author: { name: string } | null }) {
  structLast = t.author?.name ?? '';
}
structBus.on('pick', structOnAuthor);

export function StructPicked() {
  const todo = startQuery().todos({ limit: 21 })[0]!;
  const [, setShown] = useState('');
  useEffect(() => {
    structBus.emit('pick', todo);
    setShown(structLast);
  }, [todo]);
  return <>{structLast}</>;
}

// An object of callbacks of an index signature, the type parameter taken from the data handed alongside.
function structFormatEach<V>(formats: { [key: string]: (value: V) => string }, value: V) {
  return Object.values(formats).map((format) => format(value));
}
export function StructFormatted() {
  const todo = startQuery().todos({ limit: 21 })[0]!;
  return <>{structFormatEach({ s: (t: { text: string }) => t.text }, todo)}</>;
}
