import { computed, signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { client } from './client';

const api = connect(client);

export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export const listQuery = defineQuery((query, limit: number) => query.todos({ limit }));
export const viewerQuery = defineQuery((query) => query.viewer);

export const selected = signal('1');
export const limit = computed(() => 10 + selected.value.length);

/** The selected todo: what its readers read, in any module, is in todoQuery's operation. */
export const todo = api.live(todoQuery, selected);
export const list = api.live(listQuery, limit, { keepPrevious: true });
export const viewer = api.live(viewerQuery);

// Read in the module that holds it.
export const title = computed(() => todo.data.value?.text ?? '');
// A projection other modules read.
export const author = computed(() => ({ name: todo.data.value?.author?.name }));
