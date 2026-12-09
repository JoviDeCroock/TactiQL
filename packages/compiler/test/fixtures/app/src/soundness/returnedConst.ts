import { startPages, startQuery, type Todo } from '../graphql';
import { useMemo } from './hooks';

// A function keeps what an array method that takes a function makes in a const, and returns it.
function openOf(todos: readonly Todo[]) {
  const open = todos.filter((todo) => !todo.done);
  return open;
}
export function Helper() {
  return openOf(startQuery().todos({ limit: 3 })).map((todo) => todo.text);
}

function firstDone(todos: readonly Todo[]) {
  const done = todos.find((todo) => todo.done);
  return done;
}
export function HelperFind() {
  return firstDone(startQuery().todos({ limit: 3 }))?.author.name;
}

function useOpenTodos() {
  const open = startQuery().todos({ limit: 3 }).filter((todo) => !todo.done);
  return { open, count: open.length };
}
export function Hook() {
  const { open, count } = useOpenTodos();
  return [count, open.map((todo) => todo.text)];
}

function useSorted() {
  const all = startQuery().todos({ limit: 3 });
  const sorted = useMemo(() => [...all].sort((a, b) => b.id.localeCompare(a.id)), [all]);
  return { sorted };
}
export function HookMemo() {
  return useSorted().sorted.map((todo) => todo.text);
}

// A feed's items, kept in a const and returned in an object, read as `useData().todos`.
function useData(size: number) {
  const query = startQuery();
  const feed = startPages(
    query,
    (query, after: string | null = null) => query.todoPages({ first: size, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const todos = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node);
  return { todos };
}
export function FeedItems(size: number) {
  return useData(size).todos.map((todo) => todo.text);
}
