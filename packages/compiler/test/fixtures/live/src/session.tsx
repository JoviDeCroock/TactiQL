import { computed, signal } from '@preact/signals';
import { connect, defineQuery, type Client } from './graphql';

declare function makeClient(token: string): Client;

export const token = signal<string | null>(null);
export const session = computed(() => (token.value ? makeClient(token.value) : null));
export const api = connect(session);
const sessionQuery = defineQuery((query, id: string) => query.todo({ id }));
export const mine = api.live(sessionQuery, '1');

export function Badge() {
  return <p>{mine.data.value?.text}</p>;
}

// Made in a component: its readers cannot be found by a name, on a session api too.
export function Inside() {
  const local = api.live(sessionQuery, '2');
  return local;
}

// The client of that moment, for good.
export const once = connect(session.value);
export const peeked = connect(session.peek()!);
// In a component the value is read on each render: not reported.
export function Fresh() {
  const current = connect(session.value!);
  return current;
}
