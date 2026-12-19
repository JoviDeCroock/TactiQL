import { Hydrate } from '@tactiql/runtime/react';
import { Later, QueryBoundary, startMutation, startPages, startQuery, useAction, type Api, type Todo } from './graphql';
import { latest, viewer } from './queries';

/**
 * The page, the same on the server and in the browser. `<Hydrate>` sends what the server's api
 * fetched to the browser, which hydrates every boundary from it without a request. On the
 * server `api` is the request's (the visitor's cookie), in the browser the tab's.
 */
export function Page({ api }: { api: Api }) {
  return (
    <Hydrate api={api} url="/graphql">
      <App />
    </Hydrate>
  );
}

export function App() {
  return (
    <main>
      <QueryBoundary pending={<p id="viewer-pending">Loading…</p>} fallback={<p role="alert">Could not load the visitor.</p>}>
        <Viewer />
      </QueryBoundary>
      <QueryBoundary pending={<p id="latest-pending">Loading the latest…</p>} fallback={<p role="alert">Could not load the latest.</p>}>
        <Latest />
      </QueryBoundary>
      <QueryBoundary pending={<p id="feed-pending">Loading every todo…</p>} fallback={<p role="alert">Could not load every todo.</p>}>
        <Feed />
      </QueryBoundary>
    </main>
  );
}

export function Viewer() {
  const me = startQuery(viewer);
  if (!me) {
    return (
      <p id="viewer">
        Signed out. Sign in as <a href="/sign-in?name=ada">Ada</a> or <a href="/sign-in?name=grace">Grace</a>.
      </p>
    );
  }
  return (
    <p id="viewer">
      Signed in as <strong id="name">{me.name}</strong>. <a href="/sign-out">Sign out</a>
    </p>
  );
}

export function Latest() {
  const todos = startQuery(latest);
  return (
    <ul id="latest">
      {todos.map((todo) => (
        <Row key={todo.id} todo={todo} />
      ))}
    </ul>
  );
}

export function Row({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const [toggle, toggling] = useAction(async () => (await mutation.toggleTodo({ id: todo.id })).status);
  return (
    <li>
      <span className="text">{todo.text}</span>{' '}
      <button className="toggle" disabled={toggling} onClick={() => toggle()}>
        {todo.status === 'DONE' ? 'Done' : 'Open'}
      </button>{' '}
      {/* Streams after the rest of the page: its fields come in a part of their own. */}
      <Later pending={<em className="comments-pending">comments…</em>} fallback={<em>no comments</em>}>
        <Comments todo={todo} />
      </Later>
    </li>
  );
}

export function Comments({ todo }: { todo: Todo }) {
  return <span className="comments">{todo.comments({ first: 2 }).map((comment) => comment.body).join(', ')}</span>;
}

export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <section>
      <h2>Every todo</h2>
      <ul id="feed">
        {feed.pages.flatMap((page) => page.edges).map((edge) => (
          <li key={edge.cursor}>{edge.node.text}</li>
        ))}
      </ul>
      {feed.hasMore && (
        <button id="more" disabled={feed.loading} onClick={() => feed.loadMore()}>
          More
        </button>
      )}
    </section>
  );
}
