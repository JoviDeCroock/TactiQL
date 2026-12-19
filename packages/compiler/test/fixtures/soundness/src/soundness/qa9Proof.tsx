import { startPages, startQuery, type Todo } from '../graphql'; import { createContext, useContext } from 'react';

// Followed on main as well, kept as proof: a feed, a hook's own query and a context, each of either of two hooks.
function useQaOpen() {
  return startPages((root, after: string | null = null) => root.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
}
function useQaDone() {
  return startPages((root, after: string | null = null) => root.todoPages({ first: 3, after, status: 'DONE' }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
}
export function EitherFeed(flag: boolean) {
  const useFeed = flag ? useQaOpen : useQaDone;
  const feed = useFeed();
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text));
}

function useQaFirst() {
  return startQuery().todos({ limit: 1 })[0];
}
function useQaSecond() {
  return startQuery().todos({ limit: 2 })[1];
}
export function EitherOwnQuery(flag: boolean) {
  const use = flag ? useQaFirst : useQaSecond;
  return use()?.text;
}

export const QaFirstTodo = createContext<Todo | null>(null);
export const QaSecondTodo = createContext<Todo | null>(null);
function useQaFirstTodo() {
  return useContext(QaFirstTodo);
}
function useQaSecondTodo() {
  return useContext(QaSecondTodo);
}
export function QaContextReader({ flag }: { flag: boolean }) {
  const use = flag ? useQaFirstTodo : useQaSecondTodo;
  return <p>{use()?.done ? 'done' : 'open'}</p>;
}
export function EitherContext() {
  return (
    <QaFirstTodo.Provider value={startQuery().todos({ limit: 3 })[0]!}>
      <QaSecondTodo.Provider value={startQuery().todos({ limit: 1, offset: 2 })[0]!}>
        <QaContextReader flag />
      </QaSecondTodo.Provider>
    </QaFirstTodo.Provider>
  );
}
