'use client';
import { startQuery } from '../../graphql';
import { commentsOf } from '../../queries';

/** Live data: the definition, hydrated from what the server preloaded. */
export function Comments({ id }: { id: string }) {
  const comments = startQuery(commentsOf, id);
  return <ul>{comments.map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
