import { computed, signal, type ReadonlySignal } from '@preact/signals';
import { connect, defineQuery, type Todo } from './graphql';
import { client } from './client';
import { selected, todo } from './queries';

const api = connect(client);
const errorQuery = defineQuery((query, id: string) => query.todo({ id }));

declare function register(value: unknown): void;
declare const key: 'data' | 'loading';

export function Inside() {
  const local = api.live(errorQuery, '1');
  return local;
}
export const once = api.live(errorQuery, selected.value);
export const getter = api.live(errorQuery, () => selected.value);
export const derived = api.live(errorQuery, computed(() => selected.value));

export const holder = { todo };
register(todo.data);
export const dynamic = todo[key];
export let changing = todo;

function Comments({ data }: { data: ReadonlySignal<Todo | undefined> }) {
  return <p>{data.value?.comments({ first: 1 }).length}</p>;
}
// A plain object in a signal cannot answer a read with arguments: mock() can.
export const plain = <Comments data={signal({ text: 'x' } as Todo)} />;

// A field argument computed from the live query's own data: a query cannot depend on its own result.
export function counted() {
  return derived.data.value?.comments({ first: derived.data.value?.tags.length }).length;
}
