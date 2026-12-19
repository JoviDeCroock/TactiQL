import { signal } from '@preact/signals'; import { createContext, useContext } from 'react';
import { startPages, startQuery, type User } from '../graphql';

// A nested feed whose page function reads a value every query computes for itself (a
// module const, a signal, a context) or a prop of the reader: page one is read through
// the parent's query, later pages through the pages query. `touch` is code out of sight
// that changes the value before a page is read (on the page the test says).
const CFG = { first: 2 as number };
export const size = signal(2);
export const Prefs = createContext({ first: 2 });

type Touch = (value: object) => void;

function constTodos(user: User, touch: Touch) {
  const feed = startPages(user, (user, after: string | null = null) => {
    touch(CFG);
    return user.todoPages({ first: CFG.first, after });
  }, (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text));
}
export function Const(touch: Touch) {
  const viewer = startQuery().viewer;
  return viewer && constTodos(viewer, touch);
}

function signalTodos(user: User, touch: Touch) {
  const feed = startPages(user, (user, after: string | null = null) => {
    touch(size);
    return user.todoPages({ first: size.value, after });
  }, (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text));
}
export function Signal(touch: Touch) {
  const viewer = startQuery().viewer;
  return viewer && signalTodos(viewer, touch);
}

function propTodos(user: User, opts: { first: number }, touch: Touch) {
  const feed = startPages(user, (user, after: string | null = null) => {
    touch(opts);
    return user.todoPages({ first: opts.first, after });
  }, (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text));
}
export function Prop(touch: Touch) {
  const viewer = startQuery().viewer;
  return viewer && propTodos(viewer, { first: 2 }, touch);
}

function contextTodos(user: User) {
  const prefs = useContext(Prefs);
  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: prefs.first, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges.map((edge) => edge.node.text));
}
// `between` stands for a provider out of sight between the start and the reader.
export function Context(between: () => void) {
  const viewer = startQuery().viewer;
  between();
  return viewer && contextTodos(viewer);
}
