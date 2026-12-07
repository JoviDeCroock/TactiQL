'use client';
import { startQuery } from '../../../graphql';
import { commentsOf } from '../../../queries';

/** Live data the page preloaded: rendered from what <Hydrate> sent, without a request. */
export function Comments({ id }: { id: string }) {
  const comments = startQuery(commentsOf, id);
  return <ul id="comments">{comments.map((comment) => <li key={comment.id}>{comment.body} ({comment.author.name})</li>)}</ul>;
}
