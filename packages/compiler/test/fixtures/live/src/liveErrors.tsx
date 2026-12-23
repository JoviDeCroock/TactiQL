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

// The signal read once inside an expression or an object.
const objectQuery = defineQuery((query, { id }: { id: string }) => query.todo({ id }));
export const templated = api.live(errorQuery, `${selected.value}`);
export const defaulted = api.live(errorQuery, selected.value ?? '1');
export const converted = api.live(errorQuery, String(selected.peek()));
export const objected = api.live(objectQuery, { id: selected.value });
export const fromData = api.live(errorQuery, derived.data.value?.id ?? '1');

// A value of the reader's own passed on as a field argument: the live query cannot compute it where it runs.
function firstComments(todo: Todo, count: number) {
  return todo.comments({ first: count }).length;
}
export function passedOn(extra: number) {
  const shown = derived.data.value;
  return shown ? firstComments(shown, extra) : null;
}
// The live query's own data passed on as a field argument: a query cannot depend on its own result.
export function passedOwn() {
  const shown = derived.data.value;
  return shown ? firstComments(shown, derived.data.value?.tags.length ?? 0) : null;
}
// The same through a local of the reader: the fix quotes what the local stands for, which a module-level const can read.
export function viaLocal() {
  const shown = derived.data.value;
  return shown?.comments({ first: shown?.tags.length ?? 0 }).length;
}
