import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { Hydrate } from '@tactiql/runtime/react';
import { getApi } from '../../../api';
import { QueryBoundary } from '../../../graphql';
import { commentsOf, todoById } from '../../../queries';
import { Comments } from './Comments';
import { LiveStatus } from './LiveStatus';
import { OpenTodos } from './OpenTodos';
import { TodoCard } from './TodoCard';

export default async function TodoPage({ params }: { params: Promise<{ id: string }> }) {
  const api = getApi();
  const { id } = await params;
  const todo = await api.fetch(todoById, id);
  if (!todo) notFound();
  // For <Comments>, a client component below: <Hydrate> waits for it and sends it.
  void api.preload(commentsOf, id);
  return (
    <main>
      <Hydrate api={api} url="/graphql">
        <TodoCard todo={todo} />
        <QueryBoundary fallback={<p role="alert">Could not load this.</p>}>
          <LiveStatus id={id} />
          <Comments id={id} />
        </QueryBoundary>
      </Hydrate>
      <Suspense fallback={<p id="open-loading">Loading open todos…</p>}>
        <OpenTodos />
      </Suspense>
    </main>
  );
}
