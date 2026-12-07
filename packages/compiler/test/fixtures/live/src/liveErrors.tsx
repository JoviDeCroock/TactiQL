import { computed } from '@preact/signals';
import { connect, defineQuery } from './graphql';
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
