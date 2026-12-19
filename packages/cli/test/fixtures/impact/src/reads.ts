import { track } from 'analytics';
import { startMutation, startQuery, temporaryId, type User } from './graphql';

// Reads of fields the next schema removes, retypes or deprecates.
export function todoTexts() {
  const query = startQuery();
  return query.todos({ status: 'OPEN' }).map((todo) => `${todo.text} ${todo.status} ${todo.author.name}`).concat(String(query.openCount));
}

export function shortList() {
  return startQuery().todos().map((todo) => todo.id);
}

export function found(text: string) {
  return startQuery().search({ text }).map((result) => (result.__typename === 'User' ? result.name : result.id));
}

export function bookTitles() {
  return startQuery().books.map((book) => book.title);
}

// Data the compiler cannot follow: handed to a library typed Record<string, unknown> (TACTIQL1352), and cast back
// through JSON (TACTIQL1001).
export function sendGadget() {
  const gadget = startQuery().gadget;
  track(gadget);
  return gadget.label;
}

export function viewerName() {
  const viewer = startQuery().viewer;
  return (JSON.parse(JSON.stringify(viewer)) as User).name;
}

// Code that names a field without a request: an optimistic value (one of a scalar mutation too), an insert value, a patch.
export async function renameTodo(id: string, text: string) {
  await startMutation().rename({ id, text }, { optimistic: { id, text, note: 'renamed' } });
}

export async function addTodo(text: string) {
  const query = startQuery();
  const todos = query.todos({ status: 'OPEN' });
  await startMutation().addTodo({ input: { text } }, { insert: { into: todos, value: { id: temporaryId(), text, status: 'OPEN', author: { id: query.viewer.id, name: query.viewer.name }, tags: [] } } });
}

export async function archiveAll(ids: string[]) {
  await startMutation().markDone({ ids }, { patch: ids.map((id) => ({ __typename: 'Todo' as const, id, archived: true })) });
}

export async function close(id: string) {
  await startMutation().setStatus({ id, status: 'DONE' });
}

export async function retire(id: string) {
  await startMutation().archive({ id }, { optimistic: { __typename: 'Todo', id, legacy: null } });
}
