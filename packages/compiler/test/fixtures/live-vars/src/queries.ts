import { computed, signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { client } from './client';

const api = connect(client);

// One definition per case, so each document shows what its readers make of it.
export const includeQuery = defineQuery((query, id: string) => query.todo({ id }));
export const loadingQuery = defineQuery((query, id: string) => query.todo({ id: `${id}` }));
export const dataGuardQuery = defineQuery((query, id: string) => query.todo({ id: '' + id }));
export const argumentQuery = defineQuery((query, id: string) => query.todo({ id: id + '' }));
export const propsQuery = defineQuery((query, id: string) => query.todo({ id: id ?? '1' }));

export const selected = signal('1');
export const details = signal(false);
export const size = signal(5);
export const more = computed(() => details.value && size.value > 2);
/** A module value that is not a signal: read each time the definition runs, not followed. */
export const config = { locale: 'en' };

export const included = api.live(includeQuery, selected);
export const loadingTodo = api.live(loadingQuery, selected);
export const guarded = api.live(dataGuardQuery, selected);
export const argued = api.live(argumentQuery, selected);
export const propped = api.live(propsQuery, selected);
