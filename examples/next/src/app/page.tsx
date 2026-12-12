import Link from 'next/link';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../api';
import { QueryBoundary } from '../graphql';
import { allTodos, inbox } from '../queries';
import { Feed } from './Feed';

/** Rendered for each request: the data is never baked into the build. */
export const dynamic = 'force-dynamic';

/**
 * A server component: the list is plain data, read here. The feed's first page is preloaded
 * with the request's api, so Feed (a client component) reads it from <Hydrate>: the server's
 * HTML pass never asks for it without the api's credentials, and the browser does not ask again.
 */
export default async function Home() {
  const api = getApi();
  void api.preload(inbox);
  const todos = await api.fetch(allTodos);
  return (
    <main>
      <ul id="todos">
        {todos.map((todo) => (
          <li key={todo.id}>
            <Link href={`/todos/${todo.id}`}>{todo.text}</Link>
          </li>
        ))}
      </ul>
      <Hydrate api={api} url="/graphql">
        <QueryBoundary pending={<p>Loading the feed…</p>} fallback={<p role="alert">Could not load this.</p>}>
          <Feed />
        </QueryBoundary>
      </Hydrate>
    </main>
  );
}
