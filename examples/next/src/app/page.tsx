import Link from 'next/link';
import { Hydrate } from '@nogql/runtime/react';
import { getApi } from '../api';
import { QueryBoundary } from '../graphql';
import { allTodos } from '../queries';
import { Feed } from './Feed';

/** Rendered for each request: the data is never baked into the build. */
export const dynamic = 'force-dynamic';

/** A server component: the list is plain data, read here. */
export default async function Home() {
  const api = getApi();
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
