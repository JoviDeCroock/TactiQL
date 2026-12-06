import { refetch, startPages, type Status, type Todo } from '../graphql';
import { TodoItem } from '../TodoItem';

// A cursor-paginated list: each page is one run of Feed_feedPagesQuery.
export function Feed({ status }: { status: Status }) {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after, status }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),
  );
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => <TodoItem todo={edge.node} />)}
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More</button>}
      <button onClick={() => refetch(feed)}>Refresh</button>
    </ul>
  );
}

// Offsets: the page parameter's default is the first page.
export function Offsets() {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 10, offset }),
    (page, offset) => (page.length === 10 ? offset + 10 : undefined),
  );
  return feed.pages.flat().map((todo) => todo.text);
}

// Two lists in one component, pages that are objects, a guard on the page parameter
// and a page parameter that is an object.
export function Board({ size }: { size: number }) {
  const open = startPages(
    (query, after: string | null = null) => ({
      list: query.todoPages({ first: size, after, status: 'OPEN' }),
      viewer: after === null ? query.viewer : null,
    }),
    (page) => page.list.pageInfo.endCursor ?? undefined,
  );
  const done = startPages(
    (query, { after, first }: { after: string | null; first: number } = { after: null, first: size }) =>
      query.todoPages({ first, after, status: 'DONE' }),
    (page, cursor) => (page.pageInfo.hasNextPage ? { after: page.pageInfo.endCursor, first: cursor.first } : undefined),
  );
  return [
    open.pages[0]?.viewer?.name,
    open.pages.map((page) => page.list.edges.map((edge) => edge.node.text)),
    done.pages.flatMap((page) => page.edges).map((edge) => edge.node.done),
  ];
}

function Comments({ todo, first }: { todo: Todo; first: number }) {
  return todo.comments({ first }).map((comment) => comment.body);
}

// A fragment argument passed where the pages are rendered is computed per page too.
export function Discussed({ first }: { first: number }) {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 5, offset }),
    (page, offset) => (page.length === 5 ? offset + 5 : undefined),
  );
  return feed.pages.flat().map((todo) => <Comments todo={todo} first={first} />);
}
