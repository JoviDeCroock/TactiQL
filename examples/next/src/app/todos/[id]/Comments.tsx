'use client';
import { startQuery } from '../../../graphql';
import { commentsOf } from '../../../queries';
import { Avatar } from './Avatar';

/** Live data the page preloaded: rendered from what <Hydrate> sent, without a request. */
export function Comments({ id }: { id: string }) {
  const comments = startQuery(commentsOf, id);
  const [first] = comments;
  return (
    <section>
      {first && <p id="first-commenter"><Avatar user={first.author} size={48} /></p>}
      <ul id="comments">{comments.map((comment) => <li key={comment.id}><Avatar user={comment.author} size={16} />{comment.body} ({comment.author.name})</li>)}</ul>
    </section>
  );
}
