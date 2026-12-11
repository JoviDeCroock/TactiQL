import { startPages, startQuery, type Board } from '../graphql';

// A Board has no id and no lookup: later pages read it again by the path each parent took.
export function DerivedTodos({ board }: { board: Board }) {
  const feed = startPages(
    board,
    (board, after: string | null = null) => board.todoPages({ first: 10, after }),
    (page) => page.pageInfo.endCursor,
  );
  return feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
}

// board(name: $name): replayed with the variable the request was sent with.
export function NamedBoard({ name }: { name: string }) {
  const board = startQuery().board({ name });
  return board && <DerivedTodos board={board} />;
}

// Two occurrences in one operation: each gets its own route.
export function TwoBoards() {
  const query = startQuery();
  const a = query.board({ name: 'a' });
  const b = query.board({ name: 'b' });
  return [a && <DerivedTodos board={a} />, b && <DerivedTodos board={b} />];
}

// The parent's variable has the name of the feed's own: it is renamed in the pages operation.
export function AfterBoard({ after }: { after: string }) {
  const board = startQuery().board({ name: after });
  return board && <DerivedTodos board={board} />;
}

// Nullable steps: viewer, then its board.
export function ViewerBoard() {
  const board = startQuery().viewer?.board;
  return board && <DerivedTodos board={board} />;
}

// A type condition on the last step.
export function PinnedBoard() {
  const pinned = startQuery().pinned;
  return pinned?.__typename === 'Board' ? <DerivedTodos board={pinned} /> : null;
}
