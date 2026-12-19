// Generated combinations: each form of registries.ts with one feature. Every export runs against the executor.
import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql'; import { createContext } from 'react';

const SIZES = { avatar: 40 as number };
export const Theme = createContext({ size: 24 });

const columns: { title: string; cell: (todo: Todo) => unknown }[] = [
  { title: 'Text', cell: (todo: Todo) => todo.text },
  { title: 'Author', cell: (todo: Todo) => todo.author?.name },
];
const cells = {
  text: (todo: Todo) => todo.text as unknown,
  author: ((todo: Todo) => todo.author?.name) as (todo: Todo) => unknown,
};
const methodColumns: { title: string; cell(todo: Todo): unknown }[] = [
  { title: 'Text', cell(todo: Todo) { return todo.text; } },
  { title: 'Author', cell(todo: Todo) { return todo.author?.name; } },
];
function applyAll(list: typeof columns, todo: Todo) {
  return list.map((column) => column.cell(todo));
}

export function Destructured() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => columns.map(({ cell }) => cell(todo)));
}

export function Index() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => columns[1]!.cell(todo));
}

export function ComputedKey() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => (['text', 'author'] as const).map((key) => cells[key](todo)));
}

export function Values() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => Object.values(cells).map((cell) => cell(todo)));
}

export function Entries() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => Object.entries(cells).map(([, cell]) => cell(todo)));
}

export function MappedOut() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => columns.map((column) => column.cell).map((cell) => cell(todo)));
}

export function Filtered() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => columns.filter((column) => column.title !== 'x').map((column) => column.cell(todo)));
}

export function Helper() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => applyAll(columns, todo));
}

export function Conditional() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => (todo.done ? cells.text : cells.author)(todo));
}

export function Methods() {
  const viewer = startQuery().viewer!;
  const feed = startPages(viewer, (user: User, after: string | null = null) => user.todoPages({ first: 2, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));
  return feed.pages.flatMap((page) => page.edges).map(({ node: todo }) => methodColumns.map((column) => column.cell(todo)));
}
