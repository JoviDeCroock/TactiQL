import { connect, defineQuery, startQuery, type Client, type QueryDefinition, type Status } from '../graphql';
import { todo } from './queries';

let status: Status = 'OPEN';
const store = { status: 'OPEN' as Status };

export const fromLet = defineQuery((query) => query.todos({ status }));
export const fromStore = defineQuery((query) => query.todos({ status: store.status }));
export const twoArgs = defineQuery((query, a: number, b: number) => query.todos({ limit: a + b }));
export const nested = defineQuery((query) => { const viewer = startQuery().viewer; return query.todos({ limit: viewer ? 1 : 2 }); });
export const readsNothing = defineQuery((query) => 1);

export function Inside() {
  const local = defineQuery((query) => query.viewer);
  return startQuery(local)?.name;
}

export async function run(client: Client, def: QueryDefinition<{ text: string } | null, [id: string]>, limit: number) {
  const api = connect(client);
  const data = await api.fetch(def, 'a');
  const one = startQuery(todo, 'a');
  status = 'DONE';
  return [data?.text, one?.comments({ first: limit }).length];
}

/** The same query as `todo` in queries.ts: a second request and cache entry. */
export const sameTodo = defineQuery((query, id: string) => query.todo({ id }));

export async function loose(client: Client, read: (query: Parameters<Parameters<typeof defineQuery>[0]>[0]) => unknown, listener: (state: unknown) => void) {
  const api = connect(client);
  await api.query(read);
  return api.watch(todo, 'a', listener);
}

export async function byHand(client: Client) {
  const events = connect(client).subscription.todoAdded({ authorId: '1' })[Symbol.asyncIterator]();
  return (await events.next()).value?.text;
}

export async function taken(client: Client) {
  const { fetch } = connect(client);
  const api = connect(client);
  const load = api.watch;
  return [(await fetch(todo, 'a'))?.text, load];
}

export async function nestedOperations(client: Client) {
  const api = connect(client);
  return api.query((query) => ({ name: query.viewer?.name, more: api.query((inner) => inner.todos().length), one: api.fetch(todo, 'a') }));
}
let api: ReturnType<typeof connect>;
export const mutates = defineQuery((query) => ({ name: query.viewer?.name, added: api.mutation.addTodo({ text: 'new' }) }));

// The module writes the store: a definition cannot read it (TACTIQL1092 above).
export function setStatus(next: Status) {
  store.status = next;
}
