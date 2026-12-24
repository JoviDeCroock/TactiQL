import type { Post } from './graphql';

export function PostRow({ post, onOpen }: { post: Post; onOpen: (id: string) => void }) {
  return (
    <li>
      <button onClick={() => onOpen(post.id)}>{post.title}</button>
    </li>
  );
}
