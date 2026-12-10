import { Later, startPages, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

/** A part in a feed's rows: not built in step 1. */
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
