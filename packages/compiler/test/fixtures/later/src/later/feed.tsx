import { Later, startPages, startQuery, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

/** A part in each row of a feed: every page's request carries the @defer. */
export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <ul>
      {feed.pages.flatMap((page) => page.edges).map((edge) => (
        <li key={edge.node.id}>
          <Later pending={<p>…</p>}><Comments todo={edge.node} /></Later>
        </li>
      ))}
    </ul>
  );
}

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}<Later pending={<p>…</p>}><Comments todo={todo} /></Later></li>;
}

/** A fragment with a part, rendered in a feed's rows. */
export function FeedRows() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 10, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}</ul>;
}

/** A feed whose page one comes with the viewer's query: the same label in both documents. */
export function Nested() {
  const viewer = startQuery().viewer;
  const feed = startPages(
    viewer,
    (user, after: string | null = null) => user.todoPages({ first: 5, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    { refetchFrom: (query) => query.viewer },
  );
  return (
    <section>
      <h1>{viewer.name}</h1>
      {feed.pages.flatMap((page) => page.edges).map((edge) => (
        <Later key={edge.node.id} pending={<p>…</p>}><Comments todo={edge.node} /></Later>
      ))}
    </section>
  );
}
