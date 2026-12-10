import { Suspense } from 'react';
import { todoDetails } from './details';
import { startQuery } from './graphql';
import { todoComments } from './pageQueries';

export function TodoPage({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
  if (!todo) return <p>Not found</p>;
  return (
    <article>
      <h1>{todo.text}</h1>
      <Suspense fallback={<p>Loading comments…</p>}>
        <Comments id={id} />
      </Suspense>
    </article>
  );
}

function Comments({ id }: { id: string }) {
  const comments = startQuery(todoComments, id) ?? [];
  return <ul>{comments.map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
