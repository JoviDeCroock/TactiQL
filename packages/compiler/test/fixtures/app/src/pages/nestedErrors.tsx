import { useState } from 'react';
import { startPages, type Board, type User } from '../graphql';

declare function start(): string | null;
declare const current: User;

// No way to read a Board again by its key: no node(id:), no config entry, no refetchFrom. Later pages
// replay the path each parent took (see src/derived/); no parent here selects page one, so there is none.
export function NoPath({ board }: { board: Board }) {
  const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), (page) => page.pageInfo.endCursor);
  return feed.pages.length;
}

// refetchFrom leads to another type.
export function WrongType({ board }: { board: Board }) {
  const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), (page) => page.pageInfo.endCursor, {
    refetchFrom: (query) => query.viewer as never,
  });
  return feed.pages.length;
}

// State the parent cannot know.
export function Filtered({ user }: { user: User }) {
  const [status] = useState<'OPEN' | 'DONE'>('OPEN');
  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after, status }), (page) => page.pageInfo.endCursor);
  return feed.pages.length;
}

// A default the parent's document cannot hold.
export function Computed({ user }: { user: User }) {
  const feed = startPages(user, (user, after: string | null = start()) => user.todoPages({ first: 10, after }), (page) => page.pageInfo.endCursor);
  return feed.pages.length;
}

// Not data the function received.
export function Picked() {
  const feed = startPages(current, (other, after: string | null = null) => other.todoPages({ first: 10, after }), (page) => page.pageInfo.endCursor);
  return feed.pages.length;
}

// Data from outside the page function's first parameter.
export function Foreign({ user, viewer }: { user: User; viewer: User }) {
  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after: after ?? viewer.name }), (page) => page.pageInfo.endCursor);
  return feed.pages.length;
}
