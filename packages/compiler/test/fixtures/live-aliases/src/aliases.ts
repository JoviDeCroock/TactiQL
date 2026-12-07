import { computed } from '@preact/signals';
import * as queries from './queries';
import { current, list } from './queries';

// Module-level aliases of the live query and of its signals, and computed projections: read in other modules.
export const data = current.data;
export const { data: destructured, loading } = current;
export const same = current;
export const rows = computed(() => list.data.value?.map((todo) => ({ id: todo.id, author: todo.author, todo })) ?? []);
export const firstRow = computed(() => rows.value[0]);
export { queries };
