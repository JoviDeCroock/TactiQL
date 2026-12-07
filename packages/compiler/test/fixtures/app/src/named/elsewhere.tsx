// A function the compiler follows when it is written in place, named instead: followed, or an error that says to write it in place.
import { connect, defineQuery, startMutation, startPages, startQuery, useAction, type Client, type Todo, type WatchState } from '../graphql';
import { todo } from '../definitions/queries';

// startPages with a named next function.
function nextOffset(page: readonly Todo[], offset: number) {
  return page.length ? offset + 10 : undefined;
}
export function PagesNext() {
  const feed = startPages((query, offset = 0) => query.todos({ limit: 10, offset }), nextOffset);
  return feed.pages.flat().map((t) => t.text);
}

// api.watch with a named listener.
function listener(state: WatchState<Todo | null>) {
  console.log(state.data?.done);
}
export function Watched(client: Client) {
  return connect(client).watch(todo, 'a', listener);
}

// defineQuery with a named function.
function readViewer(query: Parameters<Parameters<typeof defineQuery>[0]>[0]) {
  return query.viewer;
}
export const viewerDef = defineQuery(readViewer);

// useAction with a named action.
export function Adder() {
  const mutation = startMutation();
  async function add(text: string) {
    return mutation.addTodo({ text });
  }
  const [run] = useAction(add);
  return <button onClick={() => run('x').then((t) => console.log(t?.done))} />;
}

// A render callback of an array method, named and as a const.
function renderTodo(t: Todo) {
  return <li>{t.tags.length}</li>;
}
const renderNote = (t: Todo) => <li>{t.note({ locale: 'en' })}</li>;
export function List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map(renderTodo)}{todos.map(renderNote)}{todos.flatMap((t) => [t]).forEach(renderTodo)}</ul>;
}

// api.query with a named function.
function readTodos(query: Parameters<Parameters<typeof defineQuery>[0]>[0]) {
  return query.todos({ limit: 1 });
}
export async function Queried(client: Client) {
  const list = await connect(client).query(readTodos);
  return list.map((t) => t.author?.name);
}

// A render prop of a project component, named.
function Row({ todo, render }: { todo: Todo; render: (t: Todo) => unknown }) {
  return <li>{render(todo) as string}</li>;
}
function authorName(t: Todo) {
  return t.author?.name;
}
export function Rows() {
  return startQuery().todos({ limit: 3 }).map((t) => <Row todo={t} render={authorName} />);
}
