import { startMutation, startQuery } from './graphql';

export function PostDetails({ id }: { id: string }) {
  const post = startQuery().post({ id });
  const mutation = startMutation();
  if (!post) return <p>No such post.</p>;
  return (
    <article>
      <h2>{post.title}</h2>
      <p>By {post.author.name}</p>
      <p>{post.body}</p>
      <ul>
        {post.comments.map((comment) => (
          <li key={comment.id}>{comment.text}</li>
        ))}
      </ul>
      <form action={async (form) => void (await mutation.renamePost({ id, title: String(form.get('title')) }))}>
        <input name="title" placeholder="New title" required /> <button>Rename</button>
      </form>
    </article>
  );
}
