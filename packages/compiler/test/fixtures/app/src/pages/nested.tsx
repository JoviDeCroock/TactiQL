import { startPages, startQuery, type Board, type User } from '../graphql';
import { TodoItem } from '../TodoItem';

// The first page comes with the parent's query; later pages through node(id:).
export function UserTodos({ user, first = 10 }: { user: User; first?: number }) {
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <TodoItem key={edge.cursor} todo={edge.node} />)}
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}
    </ul>
  );
}

// Spreads with different captured values: page one of each is specialized like a fragment argument.
export function Profile() {
  const viewer = startQuery().viewer;
  return viewer ? <UserTodos user={viewer} first={5} /> : null;
}

export function Authors() {
  return startQuery().todos({ limit: 3 }).map((todo) => todo.author && <UserTodos user={todo.author} first={20} />);
}

// A hook that returns the feed.
export function useUserTodos(user: User) {
  return startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 3, after, status: 'OPEN' }),
    (page) => page.pageInfo.endCursor,
  );
}

export function OpenTodos({ user }: { user: User }) {
  const feed = useUserTodos(user);
  return feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
}

// The query root as the source: page one rides in this component's own query.
export function RootTodos() {
  const query = startQuery();
  const feed = startPages(
    query,
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return [query.viewer?.name, feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.done)];
}

// A type without an id, read again through refetchFrom.
export function BoardTodos({ board }: { board: Board }) {
  const feed = startPages(
    board,
    (board, after: string | null = null) => board.todoPages({ first: 10, after }),
    (page) => page.pageInfo.endCursor,
    { refetchFrom: (query) => query.board({ name: board.name }) },
  );
  return feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);
}

export function Boards() {
  return startQuery().boards.map((board) => <BoardTodos key={board.name} board={board} />);
}

export function Mine() {
  const viewer = startQuery().viewer;
  return viewer && <OpenTodos user={viewer} />;
}
